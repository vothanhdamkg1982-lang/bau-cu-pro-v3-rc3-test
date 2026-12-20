'use strict';
const BASE=window.BAUCU_CONFIG.url, $=id=>document.getElementById(id);
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i, KEY=/^sb_publishable_[A-Za-z0-9_-]{1,180}$/, QR=/^[a-f0-9]{64}$/;
// Separate by application, Supabase project and room. Never store ballot choices or QR tokens.
const LEGACY_STORE='baucu-v30-rc1-legacy-disabled';
const STORE='baucu-pro-v30-rc1:'+new URL(BASE).hostname+':delegate:';
const TAB_ROOM=STORE+'tab-room';
let room='',key='',qr='',session=null,joined=false,busy=false,ballot=null,last=null,selected=new Set(),uncertain=false,stopped=false,pollTask=null,verifiedAt=0,signupPending=false,blocked=false,hadRecord=false,expectedRecord=false,rejoinRequired=false;
const recordKey=()=>STORE+room;
const storageError=()=>Error('Không đọc/ghi được phiên trên trình duyệt này. Không tạo phiên mới. Liên hệ ban tổ chức.');
const recoveryError=()=>Error('Không thể khôi phục phiên cũ. Không tự tạo mã mới; liên hệ ban tổ chức để xác minh và chuyển quyền.');
let selectionMode='touch', numberError='';
function parseNumbers(raw,candidates,limit){
 if(raw.length>4096)return {error:'Nội dung quá dài. Tối đa 500 STT.'};
 const parts=raw.split(/[\s,;]+/).filter(Boolean),allowed=new Set(candidates.map(c=>c.candidate_no)),seen=new Set();
 for(const token of parts){
  if(!/^[0-9]{1,3}$/.test(token))return {error:'Chỉ nhập STT từ 1 đến 500, phân cách bằng dấu cách, dấu phẩy hoặc xuống dòng.'};
  const n=Number(token);
  if(n<1||n>500||!allowed.has(n))return {error:`STT ${n} không có trong danh sách ứng viên.`};
  if(seen.has(n))return {error:`STT ${n} bị trùng. Vui lòng sửa lại.`};
  seen.add(n);
 }
 if(seen.size>limit)return {error:`Vượt quá số lượng được chọn (${limit}).`};
 return {values:[...seen]};
}
function syncChecks(){for(const input of $('candidates').querySelectorAll('input'))input.checked=selected.has(Number(input.dataset.candidateNo));}
function numberReview(){
 if(!ballot)return;
 text($('number-feedback'),numberError||`Đã nhập ${selected.size} STT hợp lệ.`);
 $('number-feedback').dataset.tone=numberError?'error':'ok';
 $('number-input').setAttribute('aria-invalid',numberError?'true':'false');
 text($('number-review'),numberError?'Hãy sửa dữ liệu trước khi tiếp tục.':selected.size?ballot.candidates.filter(c=>selected.has(c.candidate_no)).map(c=>c.candidate_no+'. '+c.full_name).join('\n'):'Chưa chọn ứng viên.');
}
function setMode(mode){
 if(!ballot||busy||uncertain||mode===selectionMode||numberError)return;
 selectionMode=mode;
 $('mode-touch').setAttribute('aria-pressed',String(mode==='touch'));
 $('mode-number').setAttribute('aria-pressed',String(mode==='number'));
 hide($('number-panel'),mode!=='number');hide($('candidates'),mode==='number');
 if(mode==='number'){$('number-input').value=[...selected].sort((a,b)=>a-b).join(' ');numberReview();}
 syncChecks();count();
}
function readNumbers(){
 if(!ballot||busy||uncertain||selectionMode!=='number')return;
 const result=parseNumbers($('number-input').value,ballot.candidates,ballot.selection_limit);
 numberError=result.error||'';
 if(!numberError){selected=new Set(result.values);syncChecks();}
 numberReview();count();
}
function resetNumberMode(){
 selectionMode='touch';numberError='';$('number-input').value='';text($('number-feedback'),'');text($('number-review'),'');$('number-input').setAttribute('aria-invalid','false');
 $('mode-touch').setAttribute('aria-pressed','true');$('mode-number').setAttribute('aria-pressed','false');hide($('number-panel'),true);hide($('candidates'),false);
}
$('mode-touch').addEventListener('click',()=>setMode('touch'));
$('mode-number').addEventListener('click',()=>setMode('number'));
$('number-input').addEventListener('input',readNumbers);
$('number-keypad').addEventListener('click',e=>{
 const key=e.target.closest('button[data-key]')?.dataset.key;
 if(!key||!ballot||busy||uncertain||selectionMode!=='number')return;
 const el=$('number-input');let a=el.selectionStart,b=el.selectionEnd;
 if(key==='backspace'){if(a===b)a=Math.max(0,a-1);el.setRangeText('',a,b,'end');}
 else el.setRangeText(key==='space'?' ':key,a,b,'end');
 readNumbers();
});
$('number-clear').addEventListener('click',()=>{if(!ballot||busy||uncertain||selectionMode!=='number')return;$('number-input').value='';readNumbers();});
function text(el,s){if(el.textContent!==s)el.textContent=s;}
function hide(el,v){if(el.hidden!==v)el.hidden=v;}
function disable(el,v){v=!!v;if(el.disabled!==v)el.disabled=v;}
function confirmVoter(title,message,button,tone='normal'){
 const d=$('rc88-confirm'),ok=$('rc88-ok'),cancel=$('rc88-cancel');
 if(d.open)return Promise.resolve(false);
 text($('rc88-title'),title);text($('rc88-text'),message);text(ok,button);d.dataset.tone=tone;
 return new Promise(resolve=>{
  d.onclose=()=>{const yes=d.returnValue==='yes';text($('rc88-text'),'');resolve(yes);};
  d.oncancel=e=>{e.preventDefault();d.close('no');};cancel.onclick=()=>d.close('no');ok.onclick=()=>d.close('yes');
  d.returnValue='no';d.showModal();cancel.focus();
 });
}
function say(s=''){text($('message'),s);hide($('message'),!s);text($('dock-message'),s);hide($('dock-message'),!s);}
function state(s,tone='neutral',label='THÔNG TIN'){
 text($('state'),s);$('status-card').dataset.tone=tone;text($('status-label'),label);
 document.body.classList.toggle('voted',tone==='success');
}
function connection(){const el=$('connection');const message=navigator.onLine===false?'Mất mạng · Nộp phiếu bị khóa':uncertain?'Chưa xác định kết quả gửi · Đang đối chiếu':last&&verifiedAt?'Đã xác minh máy chủ lúc '+new Date(verifiedAt).toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'}):'Chưa xác minh trạng thái máy chủ';text(el,message);el.dataset.tone=navigator.onLine===false||uncertain?'warning':last&&verifiedAt?'verified':'neutral';}
function validSession(s){return s&&typeof s.access_token==='string'&&s.access_token.length>0&&typeof s.refresh_token==='string'&&s.refresh_token.length>0&&Number.isFinite(s.expires_at);}
function save(){
 const value=JSON.stringify({room,session,joined,uncertain,signupPending,blocked,rejoinRequired});
 try{localStorage.setItem(recordKey(),value);if(localStorage.getItem(recordKey())!==value)throw Error();hadRecord=true;}
 catch{throw storageError();}
}
function loadRecord(){
 let raw,prior;
 try{raw=localStorage.getItem(recordKey());prior=raw===null?null:JSON.parse(raw);}catch{throw storageError();}
 if(raw!==null&&(!prior||prior.room!==room||typeof prior.joined!=='boolean'||typeof prior.uncertain!=='boolean'||typeof prior.signupPending!=='boolean'||typeof prior.blocked!=='boolean'||(prior.rejoinRequired!==undefined&&typeof prior.rejoinRequired!=='boolean')||(prior.session!==null&&!validSession(prior.session))||((prior.joined||prior.uncertain)&&!prior.session&&!prior.blocked)))throw recoveryError();
 if(prior){session=prior.session;joined=prior.joined;uncertain=prior.uncertain;signupPending=prior.signupPending;blocked=prior.blocked;rejoinRequired=prior.rejoinRequired===true;hadRecord=true;return;}
 if(hadRecord||session||joined)throw recoveryError();
 // Migrate the existing tab once, if it still holds the old version's session.
 try{prior=JSON.parse(sessionStorage.getItem(LEGACY_STORE)||'null');}catch{throw storageError();}
 if(prior?.room===room&&prior?.key===key&&prior.session){
  if(!validSession(prior.session))throw recoveryError();
  session=prior.session;joined=prior.joined===true;uncertain=prior.uncertain===true;save();
  try{sessionStorage.removeItem(LEGACY_STORE);}catch{}
  return;
 }
 if(expectedRecord)throw recoveryError();
 session=null;joined=false;uncertain=false;signupPending=false;blocked=false;rejoinRequired=false;
}
// Web Locks serialize refresh, signup, join and submit across tabs of this room.
// Read the latest tokens under the same lock to avoid refresh-token rotation races.
async function withRoomLock(fn,allowBlocked=false){
 if(!navigator.locks?.request)throw Error('Trình duyệt chưa hỗ trợ khóa phiên an toàn. Dùng Safari/Chrome phiên bản mới qua HTTPS.');
 return navigator.locks.request(recordKey(),async()=>{
  loadRecord();if((blocked&&!allowBlocked)||(signupPending&&!session))throw recoveryError();
  return fn();
 });
}
function blockSession(){session=null;joined=false;uncertain=false;signupPending=false;blocked=true;rejoinRequired=false;qr='';save();}

function clearBallot(){ballot=null;selected.clear();resetNumberMode();if($('candidates').hasChildNodes())$('candidates').replaceChildren();hide($('ballot'),true);document.body.classList.remove('ballot-active');disable($('submit'),true);}
async function req(path,data,auth=true,method='POST'){
 const h={apikey:key,Accept:'application/json'};if(auth){if(!session?.access_token)throw Error('Mất phiên đại biểu');h.Authorization='Bearer '+session.access_token;}if(data!==undefined)h['Content-Type']='application/json';
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),18000);let r;try{r=await fetch(BASE+path,{method,headers:h,body:data===undefined?undefined:JSON.stringify(data),signal:ctrl.signal,cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'});}catch{throw Error('Không kết nối được máy chủ. Kiểm tra mạng và thử kiểm tra trạng thái.');}finally{clearTimeout(timer);}
 let d=null;try{d=await r.json();}catch{}if(!r.ok){const invalid=d?.message==='SESSION_INVALID';const qrInvalid=path==='/rest/v1/rpc/v30_join_qr'&&r.status===404;const messages={REJOIN_INVALID:'Mã khôi phục không hợp lệ, hết hạn, đã dùng hoặc yêu cầu cũ không đủ điều kiện. Xin trưởng ban kiểm tra.',QR_INVALID:'Mã QR không còn hiệu lực. Vui lòng quét mã mới.',VOTER_NOT_APPROVED:'Đại biểu chưa được duyệt. Vui lòng chờ ban tổ chức.',CREDENTIAL_INVALID:'Quyền bỏ phiếu không hợp lệ. Kiểm tra trạng thái.',ALREADY_VOTED:'Quyền bỏ phiếu đã sử dụng. Hãy kiểm tra trạng thái.',VOTING_NOT_OPEN:'Phòng chưa mở hoặc đã khóa bỏ phiếu.',JOIN_NOT_AVAILABLE:'Phòng không còn tiếp nhận yêu cầu tham gia.',JOIN_QUEUE_FULL:'Danh sách chờ đã đầy. Liên hệ ban tổ chức.',ACCESS_DENIED:'Không có quyền thực hiện. Liên hệ ban tổ chức.'};const reason=String(d?.message||'');const e=Error(invalid?'Phiên không còn hợp lệ. Liên hệ ban tổ chức để xác minh, không tự tạo phiên mới.':qrInvalid?(d?.message==='QR_INVALID'?'Mã QR đã hết hạn hoặc không còn hiệu lực. Vui lòng quét mã QR mới do ban tổ chức cung cấp.':'Không thể tham gia bằng mã QR này. Hãy thử mã mới; nếu vẫn lỗi, báo ban tổ chức.'):(Object.hasOwn(messages,reason)?messages[reason]:r.status===429?'Quá nhiều yêu cầu tham gia. Vui lòng chờ hoặc liên hệ ban tổ chức.':r.status>=500?'Máy chủ chưa xác nhận yêu cầu. Kiểm tra trạng thái.':'Máy chủ từ chối yêu cầu (HTTP '+r.status+').'));e.status=invalid?401:r.status;e.reason=reason;throw e;}return d;
}
function take(s){if(typeof s?.access_token!=='string'||typeof s?.refresh_token!=='string'||s.user?.is_anonymous!==true)throw Error('Phiên ẩn danh không hợp lệ.');session={access_token:s.access_token,refresh_token:s.refresh_token,expires_at:Number(s.expires_at)||Math.floor(Date.now()/1000)+Number(s.expires_in||3600)};signupPending=false;save();}
async function fresh(){if(!session)throw Error('Phiên chưa được thiết lập.');if(session.expires_at-Date.now()/1000<90){take(await req('/auth/v1/token?grant_type=refresh_token',{refresh_token:session.refresh_token},false));}}
async function rpc(name,args={}){await fresh();return req('/rest/v1/rpc/'+name,{p_election_id:room,...args});}
function validRoom(d){return d?.ok===true&&d.election_id===room&&['test','production'].includes(d.election_mode);}
function validTitle(t){return typeof t==='string'&&t.trim().length>0&&t.length<=300;}
function count(){connection();if(!ballot)return;const n=selected.size,l=ballot.selection_limit;text($('count'),numberError?'STT chưa hợp lệ':`Đã chọn ${n}/${l}`);$('selection-progress').max=l;$('selection-progress').value=numberError?0:n;const exact=ballot.selection_rule==='exact';text($('count-hint'),busy?'Đang xử lý':uncertain?'Chờ đối chiếu':navigator.onLine===false||!last?.can_vote?'Chưa thể nộp':numberError?'Sửa STT để tiếp tục':exact&&n<l?`Còn thiếu ${l-n}`:n===0?'Phiếu trắng':'Đủ điều kiện chọn');disable($('submit'),!!numberError||busy||uncertain||navigator.onLine===false||!last?.can_vote||(ballot.selection_rule==='exact'?n!==l:n>l));for(const input of $('candidates').querySelectorAll('input'))disable(input,busy||uncertain||(!input.checked&&n>=l));disable($('mode-touch'),busy||uncertain||!!numberError);disable($('mode-number'),busy||uncertain);disable($('number-input'),busy||uncertain);disable($('number-clear'),busy||uncertain);for(const b of $('number-keypad').querySelectorAll('button'))disable(b,busy||uncertain);}
function renderBallot(d){if(!validRoom(d)||!validTitle(d.title)||d.status!=='open'||!['exact','at_most'].includes(d.selection_rule)||!Number.isInteger(d.selection_limit)||d.selection_limit<1||!Array.isArray(d.candidates)||d.candidates.length!==d.candidate_count||d.selection_limit>d.candidates.length||d.candidates.some(x=>!Number.isInteger(x.candidate_no)||x.candidate_no<1||typeof x.full_name!=='string')||new Set(d.candidates.map(x=>x.candidate_no)).size!==d.candidates.length)throw Error('Lá phiếu điện tử không hợp lệ.');ballot=d;selected.clear();resetNumberMode();text($('candidate-total'),d.candidates.length+' ứng viên');$('rule').textContent=(d.selection_rule==='exact'?'Chọn đúng ':'Chọn tối đa ')+d.selection_limit+' ứng viên.';const nodes=d.candidates.map(c=>{const label=document.createElement('label');label.className='choice';const input=document.createElement('input');input.type='checkbox';input.dataset.candidateNo=String(c.candidate_no);const text=document.createElement('span');text.textContent=c.candidate_no+'. '+c.full_name;input.addEventListener('change',()=>{if(input.checked&&selected.size<d.selection_limit)selected.add(c.candidate_no);else {selected.delete(c.candidate_no);input.checked=false;}count();});label.append(input,text);return label;});$('candidates').replaceChildren(...nodes);$('ballot').hidden=false;document.body.classList.add('ballot-active');count();}
async function inspect(){const d=await rpc('v30_my_voter_status');if(!validRoom(d)||!validTitle(d.title)||!['pending','approved','rejected','revoked'].includes(d.request_status)||!['draft','waiting','open','closed'].includes(d.election_status)||typeof d.can_vote!=='boolean'||typeof d.ballot_submitted!=='boolean'||typeof d.display_ref!=='string'||!/^[A-F0-9]{12}$/.test(d.display_ref))throw Error('Trạng thái phiên bầu cử không hợp lệ.');last=d;verifiedAt=Date.now();joined=true;rejoinRequired=false;save();hide($('rejoin-panel'),true);connection();text($('title'),(d.election_mode==='test'?'[KIỂM THỬ] ':'')+d.title);text($('ref'),d.display_ref);hide($('refbox'),false);hide($('join'),true);hide($('refresh'),false);hide($('leave'),false);hide($('logout'),false);
 if(d.ballot_submitted){clearBallot();uncertain=false;save();connection();state('Đã nộp phiếu thành công. Cảm ơn đại biểu.','success','✓ ĐÃ NỘP PHIẾU');say();return;}
 if(d.election_status==='closed'){clearBallot();uncertain=false;save();connection();state('Phòng đã khóa. Không thể nộp phiếu.','neutral','PHÒNG ĐÃ KHÓA');return;}
 if(d.request_status==='revoked'||d.request_status==='rejected'){clearBallot();state(d.request_status==='revoked'?'Quyền trên thiết bị này đã bị thu hồi. Liên hệ ban tổ chức nếu cần.':'Yêu cầu tham gia bị từ chối.','danger',d.request_status==='revoked'?'ĐÃ THU HỒI':'ĐÃ TỪ CHỐI');return;}
 if(d.request_status==='pending'){clearBallot();state('Đang chờ ban tổ chức xét duyệt. Vui lòng đưa mã nhận diện.','warning','CHỜ XÉT DUYỆT');return;}
 if(!d.can_vote){clearBallot();state('Đã duyệt. Chờ ban tổ chức mở bỏ phiếu.','ready','ĐÃ DUYỆT');return;}
 if(d.request_status!=='approved'||d.election_status!=='open'||d.credential_valid!==true)throw Error('Quyền bỏ phiếu không nhất quán.');
 state('Đang bỏ phiếu. Vui lòng kiểm tra lựa chọn trước khi gửi.','ready','ĐANG BỎ PHIẾU');if(!ballot)renderBallot(await rpc('v30_get_ballot'));if(uncertain){uncertain=false;save();delete $('message').dataset.pollError;say('Máy chủ báo chưa ghi nhận phiếu. Kiểm tra lựa chọn trước khi gửi lại thủ công.');}count();
}
async function action(fn,allowBlocked=false){if(busy||stopped)return;busy=true;for(const id of ['join','refresh','leave','logout','rejoin'])disable($(id),true);count();try{if(pollTask)await pollTask;await withRoomLock(fn,allowBlocked);}catch(e){last=null;clearBallot();say(e.message||'Có lỗi.');if(e.status===401||blocked||signupPending&&!session){state('Phiên cần xác minh. Liên hệ ban tổ chức; không tự tạo mã mới.','warning','CẦN XÁC MINH');hide($('join'),true);if(signupPending&&!session||e.status===401)hide($('rejoin-panel'),true);}}finally{busy=false;for(const id of ['join','refresh','leave','logout','rejoin'])disable($(id),false);count();}}
$('join').addEventListener('click',()=>action(async()=>{
 say();if(joined){await inspect();return;}
 if(rejoinRequired)throw Error('Cần dùng mã khôi phục do trưởng ban cấp.');
 if(!QR.test(qr))throw Error('Hãy quét lại QR còn hiệu lực.');
 if(!session){
  // Persist the attempt BEFORE signup. If its response is lost, do not silently create another identity.
  signupPending=true;save();
  try{take(await req('/auth/v1/signup',{data:{}},false));}
  catch(e){if([400,422,429].includes(e.status)&&!session){signupPending=false;save();}throw e;}
 }
 // A previous join response may have been lost. Recover the existing request before trying the QR.
 try{await inspect();qr='';return;}catch(e){if(e.status!==404||e.reason!=='REQUEST_NOT_FOUND')throw e;}
 const d=await rpc('v30_join_qr',{p_qr_token:qr});if(!validRoom(d)||!/^[A-F0-9]{12}$/.test(d.display_ref))throw Error('Chưa xác nhận yêu cầu tham gia.');joined=true;qr='';save();$('join').hidden=true;$('refresh').hidden=false;$('leave').hidden=false;$('logout').hidden=false;await inspect();
}));
function showRejoin(){
 clearBallot();hide($('join'),true);hide($('refbox'),true);hide($('refresh'),true);hide($('leave'),true);hide($('logout'),true);
 hide($('rejoin-panel'),!QR.test(qr));state(QR.test(qr)?'Bạn đã rời phiên cũ. Nhập mã khôi phục dùng một lần do trưởng ban cấp sau khi xác minh.':'Quét QR còn hiệu lực và xin mã khôi phục từ trưởng ban.','warning','THAM GIA LẠI');
}
$('rejoin').addEventListener('click',()=>action(async()=>{
 say();if(joined){await inspect();return;}
 if(!blocked&&!rejoinRequired)throw Error('Không ở trạng thái khôi phục.');
 const code=$('rejoin-code').value.trim().toLowerCase();$('rejoin-code').value='';
 if(!QR.test(qr)||!/^([a-f0-9]{32})$/.test(code))throw Error('Cần QR còn hiệu lực và mã khôi phục 32 ký tự do trưởng ban cấp.');
 if(!await confirmVoter('Yêu cầu tham gia lại','Bạn đã được trưởng ban xác minh và cấp mã khôi phục? Yêu cầu mới vẫn phải chờ duyệt; không tự cấp quyền bỏ phiếu.','Gửi yêu cầu'))return;
 if(blocked){blocked=false;rejoinRequired=true;save();}
 if(!session){signupPending=true;save();try{take(await req('/auth/v1/signup',{data:{}},false));}catch(e){if([400,422,429].includes(e.status)&&!session){signupPending=false;save();}throw e;}}
 try{await inspect();qr='';return;}catch(e){if(e.status!==404||e.reason!=='REQUEST_NOT_FOUND')throw e;}
 const d=await rpc('v30_rejoin_qr',{p_qr_token:qr,p_rejoin_code:code});
 if(!validRoom(d)||d.request_status!=='pending'||!(/^[A-F0-9]{12}$/.test(d.display_ref)))throw Error('Chưa xác nhận yêu cầu khôi phục.');
 joined=true;rejoinRequired=false;qr='';save();hide($('rejoin-panel'),true);await inspect();
},true));
$('refresh').addEventListener('click',()=>action(async()=>{say();await inspect();if(uncertain&&last?.can_vote){uncertain=false;save();say('Máy chủ báo chưa ghi nhận phiếu. Kiểm tra lựa chọn trước khi gửi lại thủ công.');}}));
$('submit').addEventListener('click',()=>action(async()=>{if(!ballot||!last?.can_vote||uncertain||numberError||navigator.onLine===false)return;const choices=[...selected].sort((a,b)=>a-b),n=ballot.selection_limit;if((ballot.selection_rule==='exact'&&choices.length!==n)||choices.length>n)return;if(!await confirmVoter(choices.length?'Xác nhận nộp phiếu':'Xác nhận phiếu trắng',choices.length?`Bạn đã chọn ${choices.length} ứng viên.\nSau khi máy chủ nhận phiếu thành công, không thể sửa hoặc xem lại lựa chọn.`:'Bạn chưa chọn ứng viên nào. Đây là phiếu trắng. Sau khi máy chủ nhận phiếu, không thể sửa lại.',choices.length?'Xác nhận nộp':'Nộp phiếu trắng',choices.length?'normal':'danger'))return;const shownBallot=ballot;await inspect();if(navigator.onLine===false||!last?.can_vote||last.ballot_submitted||ballot!==shownBallot||uncertain){say('Chưa thể nộp phiếu. Kiểm tra trạng thái hoặc liên hệ ban tổ chức.');return;}uncertain=true;save();count();say('Đang gửi phiếu…');try{const d=await rpc('v30_submit_ballot',{p_choices:choices});if(!validRoom(d)||d.status!=='accepted'||d.ballot_submitted!==true)throw Error('Chưa xác nhận kết quả gửi.');last={...last,ballot_submitted:true,can_vote:false};uncertain=false;save();clearBallot();connection();state('Đã nộp phiếu thành công. Cảm ơn đại biểu.','success','✓ ĐÃ NỘP PHIẾU');say();}catch{say('Chưa xác định kết quả gửi. Nhấn Kiểm tra trạng thái; không tự động gửi lại.');try{await inspect();}catch{} }}));
$('leave').addEventListener('click',()=>action(async()=>{
 if(!await confirmVoter('Tạm rời trang','Phiên đại biểu được giữ trên trình duyệt này. Khi quay lại bằng QR, hệ thống sẽ kiểm tra trạng thái cũ. Lựa chọn chưa nộp không được lưu.','Tạm rời trang'))return;
 save();clearBallot();stopped=true;location.replace('../index.html');
}));
$('logout').addEventListener('click',()=>action(async()=>{
 if(!await confirmVoter('Đăng xuất thực sự','Chỉ dùng trên thiết bị dùng chung hoặc khi kết thúc sử dụng. Phiên cũ sẽ bị xóa khỏi trình duyệt; không tự cấp mã mới cho phòng này. Nếu cần tham gia lại, báo ban tổ chức xác minh và chuyển quyền.','Đăng xuất','danger'))return;
 let ok=true;try{await fresh();await req('/auth/v1/logout?scope=local',undefined);}catch{ok=false;}
 blockSession();clearBallot();stopped=true;for(const id of ['refbox','leave','logout','refresh','join'])hide($(id),true);
 state('Đã xóa phiên trên thiết bị. Quét QR còn hiệu lực và xin mã khôi phục từ trưởng ban nếu cần quay lại.');say(ok?'':'Chưa xác nhận đăng xuất máy chủ. Không tạo phiên mới; báo ban tổ chức.');
}));
function init(hash=location.hash){
 const fixedKey=window.BAUCU_CONFIG.publishableKey;
 const f=new URLSearchParams(hash.slice(1)),r=f.get('room'),t=f.get('qr');
 if(location.hash)history.replaceState(null,'',location.pathname);
 if(!KEY.test(fixedKey)){state('Chưa cấu hình máy chủ. Liên hệ ban tổ chức.');return;}
 key=fixedKey;
 if(hash){
  if(f.getAll('room').length!==1||f.getAll('qr').length!==1||[...f.keys()].some(k=>k!=='room'&&k!=='qr')||!UUID.test(r||'')||!QR.test(t||'')){state('QR không hợp lệ. Hãy quét mã mới từ ban tổ chức.');return;}
  room=r.toLowerCase();qr=t;
 }else{
  try{const pointer=sessionStorage.getItem(TAB_ROOM),old=JSON.parse(sessionStorage.getItem(LEGACY_STORE)||'null');room=UUID.test(pointer||'')?pointer:old?.key===key&&UUID.test(old.room||'')?old.room:'';}catch{state(storageError().message);return;}
  if(!room){state('Hãy quét Smart QR do ban tổ chức cung cấp.');return;}
 }
 try{expectedRecord=sessionStorage.getItem(TAB_ROOM)===room;sessionStorage.setItem(TAB_ROOM,room);}catch{state(storageError().message);return;}
 action(async()=>{
  // Probe storage before exposing signup, even in browsers that deny writes in private mode.
  if(!hadRecord){save();}
  if(blocked||rejoinRequired&&!joined){if(!blocked&&session){try{await inspect();qr='';return;}catch(e){if(e.status!==404||e.reason!=='REQUEST_NOT_FOUND')throw e;}}showRejoin();return;}
  if(joined){qr='';if(uncertain)say('Phiên trước chưa xác định kết quả gửi. Đang kiểm tra máy chủ, không tự gửi lại.');hide($('refresh'),false);hide($('leave'),false);hide($('logout'),false);await inspect();}
  else if(qr){state('Sẵn sàng tham gia. Không cần email hoặc mật khẩu.','neutral','THAM GIA PHÒNG');hide($('join'),false);hide($('leave'),!session);hide($('logout'),!session);}
  else{state('Chưa hoàn thành tham gia. Quét lại Smart QR còn hiệu lực.');hide($('leave'),!session);hide($('logout'),!session);}
 },true);
}
// Scanning another QR into an existing tab may only change the fragment.
window.addEventListener('hashchange',()=>{if(location.hash)location.reload();});
// Silent read-only polling: never disable buttons or rebuild an unchanged ballot.
function pollStatus(){
 if(pollTask||!joined||busy||stopped||navigator.onLine===false||document.hidden||last?.ballot_submitted||last?.election_status==='closed')return;
 pollTask=(async()=>{try{await withRoomLock(inspect);if(!uncertain&&$('message').dataset.pollError==='1'){say();delete $('message').dataset.pollError;}}catch(e){last=null;count();if(e.status===401||blocked||signupPending&&!session){clearBallot();state('Phiên không còn hợp lệ. Liên hệ ban tổ chức.');hide($('join'),true);}if(!uncertain){$('message').dataset.pollError='1';say(e.message||'Chưa cập nhật được trạng thái.');}}finally{pollTask=null;}})();
 return pollTask;
}
init();setInterval(pollStatus,8000+Math.floor(Math.random()*4000));
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void pollStatus();});

window.addEventListener('offline',()=>{count();if(joined&&!last?.ballot_submitted){last=null;count();$('message').dataset.pollError='1';say(uncertain?'Mất mạng khi gửi. Chưa xác định kết quả; không gửi lại.':'Mất kết nối mạng. Tạm khóa nộp phiếu.');}});
window.addEventListener('online',()=>{if(!joined||stopped||last?.ballot_submitted)return;last=null;count();void pollStatus();});

// RC8.6: reserve the exact dock height, including safe-area and wrapped messages.
if(typeof ResizeObserver==='function'){const dock=$('vote-dock');new ResizeObserver(()=>{document.documentElement.style.setProperty('--dock-height',Math.ceil(dock.getBoundingClientRect().height)+'px');}).observe(dock);}
