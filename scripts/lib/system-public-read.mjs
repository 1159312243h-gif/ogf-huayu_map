import {execFile} from "node:child_process";
import {promisify} from "node:util";
const run=promisify(execFile);
// Windows' system HTTP/TLS stack is an independent fallback for a failed
// public GET. No shell-built URL, credentials, redirects or network settings.
const script=`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$phase='connect'
$idleExpired=$false
$headersMs=$null
$response=$null
$timer=[Diagnostics.Stopwatch]::StartNew()
$handler=[Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect=$false
$handler.AutomaticDecompression=[Net.DecompressionMethods]::None
$client=[Net.Http.HttpClient]::new($handler)
$client.Timeout=[Threading.Timeout]::InfiniteTimeSpan
$token=[Threading.CancellationTokenSource]::new([int]$env:HUAYU_PUBLIC_TIMEOUT)
$memory=[IO.MemoryStream]::new()
try {
 $request=[Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get,$env:HUAYU_PUBLIC_URL)
 $request.Headers.TryAddWithoutValidation('Accept','application/json') | Out-Null
 $request.Headers.TryAddWithoutValidation('Accept-Encoding','gzip') | Out-Null
 $response=$client.SendAsync($request,[Net.Http.HttpCompletionOption]::ResponseHeadersRead,$token.Token).GetAwaiter().GetResult()
 $headersMs=$timer.ElapsedMilliseconds
 $headers=@{}
 foreach($header in $response.Headers){$headers[$header.Key]=[string]::Join(', ',$header.Value)}
 foreach($header in $response.Content.Headers){$headers[$header.Key]=[string]::Join(', ',$header.Value)}
 $phase='body'
 $stream=$response.Content.ReadAsStreamAsync($token.Token).GetAwaiter().GetResult()
 $buffer=[byte[]]::new(32768)
 while($true){
  $idle=[Threading.CancellationTokenSource]::CreateLinkedTokenSource($token.Token)
  $idle.CancelAfter([int]$env:HUAYU_PUBLIC_IDLE)
  try {$count=$stream.ReadAsync($buffer,0,$buffer.Length,$idle.Token).GetAwaiter().GetResult()}
  catch {if($idle.IsCancellationRequested -and -not $token.IsCancellationRequested){$idleExpired=$true};throw}
  finally {$idle.Dispose()}
  if($count -eq 0){break}
  if($memory.Length+$count -gt [long]$env:HUAYU_PUBLIC_LIMIT){throw 'READ_LIMIT'}
  $memory.Write($buffer,0,$count)
 }
 $meta=@{status=[int]$response.StatusCode;headers=$headers;bytes=$memory.Length;headerMs=$headersMs;phase='body'}
} catch {
 $code=if($_.Exception.Message -eq 'READ_LIMIT'){'READ_LIMIT'}elseif($token.IsCancellationRequested){'READ_DEADLINE'}elseif($idleExpired){'READ_IDLE'}else{'SYSTEM_READ_FAILED'}
 $meta=@{error=$code;phase=$phase;bytes=$memory.Length;headerMs=$headersMs;http=$(if($response){[int]$response.StatusCode}else{$null})}
} finally {$client.Dispose();$handler.Dispose();$token.Dispose()}
$header=[Text.Encoding]::UTF8.GetBytes(($meta|ConvertTo-Json -Depth 4 -Compress))
$output=[Console]::OpenStandardOutput()
$output.Write([BitConverter]::GetBytes([int]$header.Length),0,4)
$output.Write($header,0,$header.Length)
if(-not $meta.error){$payload=$memory.ToArray();$output.Write($payload,0,$payload.Length)}
$memory.Dispose()
`;
export async function systemPublicRead(url,{timeoutMs,idleMs,maxBytes,signal},execute=run){
 const target=new URL(url);
 if(target.protocol!=="https:"||target.username||target.password)throw Object.assign(Error("INVALID_SYSTEM_PUBLIC_URL"),{code:"INVALID_PUBLIC_URL"});
 let stdout;
 try{({stdout}=await execute("pwsh",["-NoLogo","-NoProfile","-NonInteractive","-Command",script],{
  windowsHide:true,signal,timeout:Math.max(1,timeoutMs)+1000,maxBuffer:maxBytes+256*1024,encoding:"buffer",
  env:{...process.env,HUAYU_PUBLIC_URL:target.href,HUAYU_PUBLIC_TIMEOUT:String(Math.max(1,Math.floor(timeoutMs))),
   HUAYU_PUBLIC_IDLE:String(idleMs),HUAYU_PUBLIC_LIMIT:String(maxBytes)},
 }));}catch(error){if(signal?.aborted)throw signal.reason;throw Object.assign(Error("SYSTEM_READ_FAILED"),{code:"SYSTEM_READ_FAILED",phase:"connect"});}
 if(stdout.length<4)throw Object.assign(Error("SYSTEM_READ_ENVELOPE"),{code:"SYSTEM_READ_ENVELOPE"});
 const length=stdout.readUInt32LE(0);
 if(length>128*1024||length+4>stdout.length)throw Object.assign(Error("SYSTEM_READ_ENVELOPE"),{code:"SYSTEM_READ_ENVELOPE"});
 const meta=JSON.parse(stdout.subarray(4,4+length).toString("utf8")),bytes=stdout.subarray(4+length);
 if(meta.error)throw Object.assign(Error(meta.error),{code:meta.error,phase:meta.phase,metrics:{engine:"windows-system",phase:meta.phase,bytes:meta.bytes,headerMs:meta.headerMs,http:meta.http}});
 if(!Number.isInteger(meta.status)||meta.status<200||meta.status>=600||bytes.length!==meta.bytes||bytes.length>maxBytes)throw Object.assign(Error("SYSTEM_READ_ENVELOPE"),{code:"SYSTEM_READ_ENVELOPE"});
 if(meta.status>=300&&meta.status<400)throw Object.assign(Error("REDIRECT_REJECTED"),{code:"REDIRECT_REJECTED",phase:"headers"});
 return {status:meta.status,headers:new Headers(meta.headers),bytes,metrics:{engine:"windows-system",headerMs:meta.headerMs,bytes:bytes.length,phase:"body",http:meta.status}};
}

