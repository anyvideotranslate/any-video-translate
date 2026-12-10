import { useAudioPlayer, useAudioPlayerStatus, type AudioSource } from 'expo-audio';
import { useEffect, useRef } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import type { VideoSource } from 'expo-video';
import { C, F } from '@/constants/translationStyles';

const clock=(n:number)=>`${Math.floor((n||0)/60)}:${String(Math.floor((n||0)%60)).padStart(2,'0')}`;
export type PlaybackResume = { t: number; paused: boolean } | null;
export function AudioResultPlayback({source,onUnsupported,resume=null,onState}:{source:VideoSource;onUnsupported:()=>void;resume?:PlaybackResume;onState?:(t:number,playing:boolean)=>void}) {
  return Platform.OS==='web'
    ? <audio aria-label="Translated audio" controls src={typeof source==='string'?source:source&&typeof source==='object'?source.uri:undefined}
        onError={onUnsupported} style={{width:'100%'}}
        onLoadedMetadata={(e)=>{const a=e.currentTarget;if(resume){a.currentTime=resume.t;if(!resume.paused)void a.play().catch(()=>undefined);}}}
        onTimeUpdate={(e)=>onState?.(e.currentTarget.currentTime,!e.currentTarget.paused)} onPause={(e)=>onState?.(e.currentTarget.currentTime,false)} />
    : <NativeAudioPlayback source={source as AudioSource} onUnsupported={onUnsupported} resume={resume} onState={onState} />;
}
function NativeAudioPlayback({source,onUnsupported,resume,onState}:{source:AudioSource;onUnsupported:()=>void;resume:PlaybackResume;onState?:(t:number,playing:boolean)=>void}) {
  const player=useAudioPlayer(source);
  const status=useAudioPlayerStatus(player);
  const applied=useRef(false);
  const resumeRef=useRef(resume);
  const onStateRef=useRef(onState);onStateRef.current=onState;
  useEffect(()=>{if(!status.isLoaded||applied.current)return;applied.current=true;const r=resumeRef.current;if(!r)return;
    void player.seekTo(r.t).then(()=>{if(!r.paused)player.play();}).catch(()=>undefined);},[status.isLoaded,player]);
  useEffect(()=>{onStateRef.current?.(status.currentTime,status.playing);},[status.currentTime,status.playing]);
  useEffect(()=>{if(status.playbackState==='error')onUnsupported();},[status.playbackState,onUnsupported]);
  const seek=(delta:number)=>{void player.seekTo(Math.max(0,Math.min(status.duration||0,status.currentTime+delta))).catch(onUnsupported);};
  return <View accessibilityLabel="Translated audio player" style={{gap:14,padding:20,backgroundColor:'#F3EFF8',borderRadius:18}}>
    <Text style={{fontFamily:F.bold,color:C.deepViolet}}>Translated audio</Text>
    <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12}}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back 10 seconds" onPress={()=>seek(-10)} style={{padding:12}}><Text>−10 s</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={status.playing?'Pause audio':'Play audio'} disabled={!status.isLoaded}
        onPress={()=>{try{status.playing?player.pause():player.play();}catch{onUnsupported();}}}
        style={{padding:16,backgroundColor:C.deepViolet,borderRadius:24}}>
        <Text style={{color:C.paper,fontFamily:F.bold}}>{!status.isLoaded?'Loading…':status.playing?'Pause':'Play'}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Forward 10 seconds" onPress={()=>seek(10)} style={{padding:12}}><Text>+10 s</Text></Pressable>
    </View>
    <Text style={{textAlign:'center',color:C.deepViolet}}>{clock(status.currentTime)} / {clock(status.duration)}</Text>
  </View>;
}
