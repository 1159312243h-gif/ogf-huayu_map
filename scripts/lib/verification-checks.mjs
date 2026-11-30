// Each assertion remains mandatory; a failure does not hide later checks.
export async function runVerificationChecks(checks,{onResult=async()=>{}}={}){
 const results=[],errors=[];
 for(const [name,check] of checks){
  const started=Date.now();let row;
  try{row={name,status:"passed",value:await check()};}
  catch(error){errors.push(error);row={name,status:"failed",error:error.message,resource:error.resource,phase:error.phase,code:error.code};}
  row.elapsedMs=Date.now()-started;results.push(row);await onResult(row);
 }
 if(errors.length)throw Object.assign(new AggregateError(errors,"Production verification failed: "+results.filter(r=>r.status==="failed").map(r=>r.name).join(", ")),{checks:results});
 return results;
}
