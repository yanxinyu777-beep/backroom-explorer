import sharp from 'sharp';
// Source-to-original inspection views only, never resized for delivery.
// The geometry must cover the full photograph; never try crops, flips,
// upscaling or arbitrary transformations to manufacture a positive match.
const side=64;
async function frame(buffer) {
  const image=sharp(buffer,{failOn:'error',limitInputPixels:40_000_000}), info=await image.metadata();
  const turned=[5,6,7,8].includes(info.orientation);
  const width=turned?info.height:info.width,height=turned?info.width:info.height;
  const data=await image.autoOrient().resize(side,side,{fit:'fill'}).removeAlpha().greyscale().raw().toBuffer();
  if(data.length!==side*side)throw Error('FRAME_CHANNELS_INVALID');
  return {data,width,height};
}
function corr(a,b,left,top,w,h) {
  let ax=0,bx=0,aa=0,bb=0,ab=0;const n=w*h;
  for(let y=top;y<top+h;y++)for(let x=left;x<left+w;x++){
    const p=y*side+x,i=a[p],j=b[p];ax+=i;bx+=j;aa+=i*i;bb+=j*j;ab+=i*j;
  }
  const va=aa-ax*ax/n,vb=bb-bx*bx/n;
  if(va/n<36||vb/n<36)return 0;
  return Math.max(-1,Math.min(1,(ab-ax*bx/n)/Math.sqrt(va*vb)));
}
export async function comparePhotoFrames(native,article) {
  const [a,b]=await Promise.all([frame(native),frame(article)]);
  const aspectDifference=Math.abs((a.width/a.height)/(b.width/b.height)-1);
  const correlation=corr(a.data,b.data,0,0,side,side);
  const quadrants=[0,1,2,3].map(i=>corr(a.data,b.data,(i%2)*32,Math.floor(i/2)*32,32,32));
  return {correlation,weakestQuadrant:Math.min(...quadrants),aspectDifference,leftRightFlipped:false,
    fullFrameMatch:aspectDifference<=.035 && correlation>=.94 && Math.min(...quadrants)>=.80};
}
