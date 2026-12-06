/** 手机、平板（触屏）上玩：没有键盘鼠标，提示语换成触屏按钮的说法。网址带 ?touch 可以强制当成触屏。 */
export const TOUCH_PLAY=matchMedia('(pointer: coarse)').matches||new URLSearchParams(location.search).has('touch');
