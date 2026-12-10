export type OutputFormat = { output_extension?: string; output_mime?: string; download_name?: string; audio_only?: boolean };
const mime:Record<string,string>={mp4:'video/mp4',m4a:'audio/mp4',mp3:'audio/mpeg',wav:'audio/wav',ogg:'audio/ogg',opus:'audio/ogg'};
export function exportIdentity(sourceName:string, language:string, format:OutputFormat={}) {
  const ext=format.output_extension && mime[format.output_extension]?format.output_extension:'mp4';
  const clean=(s:string)=>s.replace(/[\u0000-\u001f\u007f/\\<>:"|?*]/g,'_').replace(/[ .]+$/,'').slice(0,150);
  const stem=clean(sourceName.replace(/\.[^.]+$/,''))||'translation';
  return {name:format.download_name?`${clean(format.download_name.replace(/\.[^.]+$/,''))}.${ext}`:`${stem} (${clean(language)||'translated'}).${ext}`,
    mimeType:mime[ext],extension:ext,
    uti:ext==='mp4'?'public.mpeg-4':ext==='m4a'?'com.apple.m4a-audio':ext==='mp3'?'public.mp3':ext==='wav'?'com.microsoft.waveform-audio':'org.xiph.ogg-audio'};
}
