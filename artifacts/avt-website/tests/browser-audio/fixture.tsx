import React,{useRef,useState} from 'react';
import{createRoot}from'react-dom/client';
import{QueryClient,QueryClientProvider}from'@tanstack/react-query';
import MediaPlayer,{type Kind,type Pending}from'../../src/components/translate/MediaPlayer';
import '../../src/index.css';
const calls:string[]=[];
const realFetch=window.fetch.bind(window);
window.fetch=(async(input:RequestInfo|URL,options?:RequestInit)=>{
  const u=String(input);
  if(u.includes('/media-url?kind=')){
    const k=new URL(u,location.origin).searchParams.get('kind')!;
    calls.push(k);
    return Response.json({url:k.includes('preview')?'/tone.m4a':'/tone.wav',expires_at:9999999999});
  }
  return realFetch(input,options);
}) as typeof fetch;
function Fixture(){
  const ref=useRef<HTMLMediaElement|null>(null),pending=useRef<Pending>(null);
  const [kind,setKind]=useState<Kind>('result'),[audio,setAudio]=useState(true);
  (window as any).__audio={calls,original:()=>setKind('original'),video:()=>setAudio(false)};
  return <main style={{maxWidth:780,margin:'40px auto',padding:24}}>
    <p>ANY VIDEO TRANSLATE · TRANSLATION READY</p><h1>Family voice note</h1>
    <p>Translated into Tamil · OGG / Opus</p>
    <MediaPlayer id={'a'.repeat(32)} kind={kind} videoRef={ref} pending={pending} onTimeUpdate={()=>{}} audioOnly={audio}/>
    <p><button className="avt-btn avt-btn-primary">Download Family voice note (Tamil).ogg</button></p>
    <p>The original-format audio is kept for Download and Share.</p>
  </main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><Fixture/></QueryClientProvider>);
