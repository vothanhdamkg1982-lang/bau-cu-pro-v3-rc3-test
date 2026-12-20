'use strict';
window.BauCuOnlineQR = Object.freeze({
  url(room, token) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(room) || !/^[a-f0-9]{64}$/.test(token)) throw Error('Mã phòng không hợp lệ.');
    return window.BAUCU_CONFIG.voterUrl + '#' + new URLSearchParams({room,qr:token}).toString();
  },
  draw(canvas, url) {
    const qr = new window.KPQR(-1,1); qr.addData(url); qr.make();
    const n=qr.getModuleCount(), scale=Math.max(4,Math.floor(420/(n+8)));
    canvas.width=canvas.height=(n+8)*scale;
    const ctx=canvas.getContext('2d'); ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#000';
    for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(qr.isDark(y,x))ctx.fillRect((x+4)*scale,(y+4)*scale,scale,scale);
  }
});
