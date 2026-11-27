// 計算とEXIF読み取り（画面に依存しない部分）
const R=Math.PI/180, norm=d=>((d%360)+360)%360;
function moonSunDiff(date){
  const T=(date.getTime()/86400000+2440587.5-2451545)/36525;
  const M=norm(357.52911+35999.05029*T)*R;
  const sun=280.46646+36000.76983*T+1.914602*Math.sin(M)+0.019993*Math.sin(2*M);
  const D=norm(297.8501921+445267.1114034*T)*R, m=norm(134.9633964+477198.8675055*T)*R, F=norm(93.272095+483202.0175233*T)*R;
  const moon=218.3164477+481267.88123421*T+6.288774*Math.sin(m)+1.274027*Math.sin(2*D-m)+0.658314*Math.sin(2*D)
    +0.213618*Math.sin(2*m)-0.185116*Math.sin(M)-0.114332*Math.sin(2*F)+0.058793*Math.sin(2*D-2*m)
    +0.057066*Math.sin(2*D-M-m)+0.053322*Math.sin(2*D+m);
  return norm(moon-sun);
}
// MIRC方式。その日の正午(JST)の黄経差で判定
function tideName(ymd){
  const d=moonSunDiff(new Date(ymd+'T12:00:00+09:00'));
  const h=d%180; // 180度周期
  if(h>=163||h<31) return '大潮';
  if(h<67) return '中潮';
  if(h<103) return '小潮';
  if(h<115) return '長潮';
  if(h<127) return '若潮';
  return '中潮';
}
// JPEGの撮影日時(EXIF DateTimeOriginal)。無ければnull
function exifDate(buf){
  try{
    const v=new DataView(buf); if(v.getUint16(0)!==0xFFD8) return null;
    let p=2;
    while(p+4<v.byteLength){
      const mk=v.getUint16(p), len=v.getUint16(p+2);
      if(mk===0xFFE1 && v.getUint32(p+4)===0x45786966){
        const t=p+10, le=v.getUint16(t)===0x4949;
        const u16=o=>v.getUint16(t+o,le), u32=o=>v.getUint32(t+o,le);
        const find=(ifd,tag)=>{const n=u16(ifd);for(let i=0;i<n;i++){const e=ifd+2+i*12;if(u16(e)===tag)return e;}return null;};
        const str=e=>{let s='';const o=u32(e+8);for(let i=0;i<19;i++)s+=String.fromCharCode(v.getUint8(t+o+i));return s;};
        const ifd0=u32(4), sub=find(ifd0,0x8769);
        let e=sub!==null?find(u32(sub+8),0x9003):null;
        if(e===null) e=find(ifd0,0x0132);
        if(e===null) return null;
        const m=str(e).match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
        return m?new Date(+m[1],m[2]-1,+m[3],+m[4],+m[5],+m[6]):null;
      }
      if((mk&0xFF00)!==0xFF00||mk===0xFFDA) break;
      p+=2+len;
    }
  }catch(e){}
  return null;
}
// 時系列から満潮・干潮を抽出
function extremes(times,h){
  const out=[];
  for(let i=1;i<h.length-1;i++){
    if(h[i-1]==null||h[i]==null||h[i+1]==null) continue;
    const hi=h[i]>h[i-1]&&h[i]>=h[i+1], lo=h[i]<h[i-1]&&h[i]<=h[i+1];
    if(!hi&&!lo) continue;
    const den=h[i-1]-2*h[i]+h[i+1], off=den?0.5*(h[i-1]-h[i+1])/den:0;
    out.push({type:hi?'満潮':'干潮', t:new Date(new Date(times[i]+':00+09:00').getTime()+off*3600000).getTime()});
  }
  return out;
}
