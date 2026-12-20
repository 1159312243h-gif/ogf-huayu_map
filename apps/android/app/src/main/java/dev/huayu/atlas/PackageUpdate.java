package dev.huayu.atlas;

import android.app.*;
import android.content.*;
import android.content.pm.*;
import android.net.Uri;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import org.json.*;
import java.io.*;
import java.net.*;
import java.security.MessageDigest;
import java.util.*;

final class PackageUpdate {
    private static final String BASE="https://github.com/1159312243h-gif/ogf-huayu_map/releases/download/";
    private final Activity activity;
    private volatile String phase="idle", latest="", notes="";
    private volatile int percent;
    private volatile File ready;
    private volatile JSONObject item;
    private volatile boolean closed;
    PackageUpdate(Activity a){activity=a;}
    void close(){closed=true;}
    private HttpURLConnection open(String url) throws Exception {
        for(int i=0;i<3;i++){
            URL u=new URL(url);
            if(!"https".equals(u.getProtocol())||u.getUserInfo()!=null||u.getPort()!=-1||
                !Arrays.asList("ogf-atlas.pages.dev","github.com","release-assets.githubusercontent.com","objects.githubusercontent.com").contains(u.getHost()))throw new IOException();
            HttpURLConnection c=(HttpURLConnection)u.openConnection();
            c.setInstanceFollowRedirects(false);c.setConnectTimeout(15000);c.setReadTimeout(30000);c.setUseCaches(false);
            int code=c.getResponseCode();
            if(code==200)return c;
            url=c.getHeaderField("Location");c.disconnect();
            if(code<300||code>399||url==null)throw new IOException();
        }
        throw new IOException();
    }
    private JSONObject manifest(String url) throws Exception {
        HttpURLConnection c=open(url);
        try(InputStream in=c.getInputStream();ByteArrayOutputStream out=new ByteArrayOutputStream()){
            byte[] b=new byte[4096];int n;
            while((n=in.read(b))!=-1){if(out.size()+n>131072)throw new IOException();out.write(b,0,n);}
            JSONObject m=new JSONObject(out.toString("UTF-8"));
            if(!"huayu-app-releases-v1".equals(m.getString("schema")))throw new IOException();
            return m;
        }finally{c.disconnect();}
    }
    private JSONObject apk(JSONObject m) throws Exception {
        JSONArray list=m.getJSONArray("items");
        for(int i=0;i<list.length();i++){
            JSONObject f=list.getJSONObject(i);
            if(!"android".equals(f.optString("platform")))continue;
            String v=f.getString("version"),tag=m.getString("release");
            if(!v.matches("[0-9]{1,5}\\.[0-9]{1,5}\\.[0-9]{1,5}")||!tag.matches("apps-v[0-9.]+-preview\\.[0-9]+")||
                !tag.startsWith("apps-v"+v+"-")||!f.getString("url").equals(BASE+tag+"/Huayu-Atlas-"+v+"-android-test.apk")||
                !f.getString("sha256").matches("[a-f0-9]{64}")||f.getLong("bytes")<1||f.getLong("bytes")>536870912)throw new IOException();
            return f;
        }
        throw new IOException();
    }
    private boolean newer(String v){
        String[] a=v.split("\\."),b=BuildConfig.VERSION_NAME.split("\\.");
        for(int i=0;i<3;i++){int d=Integer.parseInt(a[i])-Integer.parseInt(b[i]);if(d!=0)return d>0;}
        return false;
    }
    synchronized JSONObject command(String action)throws Exception{
        if("check".equals(action)&&ready==null&&!"checking".equals(phase)&&!"downloading".equals(phase)){
            phase="checking";new Thread(this::check,"huayu-update-check").start();
        }else if("download".equals(action)&&"available".equals(phase)){
            phase="downloading";percent=0;new Thread(this::download,"huayu-apk").start();
        }else if("install".equals(action)&&ready!=null&&"ready".equals(phase))install();
        return new JSONObject().put("version",BuildConfig.VERSION_NAME).put("phase",phase).put("latest",latest).put("notes",notes).put("percent",percent);
    }
    private void check(){
        try{
            JSONObject m=manifest("https://ogf-atlas.pages.dev/app-releases.json"),f=apk(m);
            latest=f.getString("version");notes=m.optString("notes");
            if(!newer(latest)){phase="current";return;}
            if(!activity.getPackageName().equals(f.optString("applicationId"))){phase="incompatible";return;}
            JSONObject remote=apk(manifest(BASE+m.getString("release")+"/app-releases.json"));
            if(!f.getString("sha256").equals(remote.getString("sha256"))||!f.getString("url").equals(remote.getString("url"))||f.getLong("bytes")!=remote.getLong("bytes"))throw new IOException();
            item=f;phase="available";
        }catch(Exception e){phase="failed";}
    }
    @SuppressWarnings("deprecation")
    private boolean compatible(File file)throws Exception{
        PackageManager pm=activity.getPackageManager();
        PackageInfo installed=pm.getPackageInfo(activity.getPackageName(),PackageManager.GET_SIGNATURES);
        PackageInfo next=pm.getPackageArchiveInfo(file.getPath(),PackageManager.GET_SIGNATURES);
        return next!=null&&installed.packageName.equals(next.packageName)&&latest.equals(next.versionName)&&next.versionCode>installed.versionCode&&
            installed.signatures!=null&&installed.signatures.length>0&&Arrays.equals(installed.signatures,next.signatures);
    }
    private void download(){
        File dir=new File(activity.getCacheDir(),"upgrades"),temp=null;
        try{
            if(!dir.isDirectory()&&!dir.mkdirs())throw new IOException();
            temp=File.createTempFile("update-",".part",dir);
            HttpURLConnection c=open(item.getString("url"));
            MessageDigest hash=MessageDigest.getInstance("SHA-256");
            long size=item.getLong("bytes"),sum=0;
            try(InputStream in=c.getInputStream();FileOutputStream out=new FileOutputStream(temp)){
                byte[] b=new byte[65536];int n;
                while((n=in.read(b))!=-1){sum+=n;if(closed||sum>size)throw new IOException();hash.update(b,0,n);out.write(b,0,n);percent=(int)(100*sum/size);}
                out.getFD().sync();
            }finally{c.disconnect();}
            StringBuilder hex=new StringBuilder();for(byte b:hash.digest())hex.append(String.format(Locale.ROOT,"%02x",b&255));
            if(sum!=size||!item.getString("sha256").equals(hex.toString()))throw new IOException();
            if(!compatible(temp)){phase="incompatible";return;}
            File dest=new File(dir,"update.apk");
            if(!temp.renameTo(dest))throw new IOException();
            ready=dest;phase="ready";
        }catch(Exception e){phase="failed";}
        finally{if(temp!=null&&temp.exists())temp.delete();}
    }
    private void install(){
        if(closed||activity.isFinishing())return;
        new AlertDialog.Builder(activity).setTitle("安装华域地图 "+latest).setMessage("请先保存正在编辑的内容。系统将要求确认安装，如需允许此来源，请返回后再次点击安装。")
        .setNegativeButton("稍后",null).setPositiveButton("继续",(d,w)->{
            try{
                if(!activity.getPackageManager().canRequestPackageInstalls()){
                    activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+activity.getPackageName())));return;
                }
                Uri uri=FileProvider.getUriForFile(activity,activity.getPackageName()+".updates",ready);
                activity.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(uri,"application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
            }catch(Exception e){ready=null;phase="failed";}
        }).show();
    }
}
