/** World lens: fixed horizontal framing, with optical magnification layered on top.
 * Same object/depth => same fraction of viewport width, not same physical cm. */
export const BASE_HORIZONTAL_FOV=90;
export function clampViewScale(value:number):number{
 return Number.isFinite(value)?Math.max(1,Math.min(1.3,value)):1;
}
export function landscapeViewport(width:number,height:number):boolean{
 return Number.isFinite(width)&&Number.isFinite(height)&&width>0&&height>0&&width>height;
}
export function verticalFovFromHorizontal(horizontalDegrees:number,aspect:number,magnification=1):number{
 const ratio=Number.isFinite(aspect)&&aspect>0?aspect:1;
 const zoom=Number.isFinite(magnification)&&magnification>0?magnification:1;
 return 2*Math.atan(Math.tan(horizontalDegrees*Math.PI/360)/(ratio*zoom))*180/Math.PI;
}
/** CS 1.6 的算法：「90 度」是按 4:3 的画面说的，上下固定约 73.7 度，屏幕越宽左右看到的越多。
 * 键盘鼠标默认用这个；触屏还用下面的 worldVerticalFov（左右固定 90 度，16:9 时上下只有 58.7 度，
 * 同样远的东西看起来比原版近四分之一左右）。都是 2026-11-20 用户定的。见 main.ts 的 CS_FOV；比 4:3 还窄的画面仍按左右 90 度算。
 * 开镜、「视角放大」都是在这个基础上再放大，所以 AWP 的两档（40 度、10 度）和原版在 4:3 上看到的一样大。 */
export const CS16_VERTICAL_FOV=2*Math.atan(Math.tan(Math.PI/4)/(4/3))*180/Math.PI;
export function cs16VerticalFov(width:number,height:number,viewScale=1,aimMagnification=1):number{
 if(!(width/height>4/3))return worldVerticalFov(width,height,viewScale,aimMagnification);
 return 2*Math.atan(Math.tan(CS16_VERTICAL_FOV*Math.PI/360)/(clampViewScale(viewScale)*aimMagnification))*180/Math.PI;
}
export function worldVerticalFov(width:number,height:number,viewScale=1,aimMagnification=1):number{
 return verticalFovFromHorizontal(BASE_HORIZONTAL_FOV,width/height,clampViewScale(viewScale)*aimMagnification);
}

/** Gate GPU setup as well as game rendering when first opened in portrait. */
export async function waitForLandscape(target:Pick<Window,'innerWidth'|'innerHeight'|'addEventListener'|'removeEventListener'>=window):Promise<void>{
 if(landscapeViewport(target.innerWidth,target.innerHeight))return;
 await new Promise<void>(resolve=>{
  const check=()=>{if(landscapeViewport(target.innerWidth,target.innerHeight)){target.removeEventListener('resize',check);resolve();}};
  target.addEventListener('resize',check);check();
 });
}
