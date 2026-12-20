/* RC8.4: local-only, bounded OOXML candidate import. No network or evaluation. */
(()=>{
'use strict';
const MAX_FILE=5*1024*1024, MAX_XML=8*1024*1024, MAX_ROWS=10000;
const fail=m=>{throw new Error(m);};
const utf8=new TextDecoder('utf-8',{fatal:true});
const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relns='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg='http://schemas.openxmlformats.org/package/2006/relationships';
const elements=(e,n)=>Array.from(e.getElementsByTagNameNS(ns,n));
const direct=(e,n)=>Array.from(e.children).filter(c=>c.namespaceURI===ns&&c.localName===n);
const crcTable=Uint32Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=(i>>>1)^((i&1)?0xedb88320:0);return i>>>0;});
function crc(b){let x=0xffffffff;for(const c of b)x=(x>>>8)^crcTable[(x^c)&255];return (x^0xffffffff)>>>0;}
function zipReader(ab){
 const b=new Uint8Array(ab),v=new DataView(ab),u16=p=>v.getUint16(p,true),u32=p=>v.getUint32(p,true);
 if(b.length<22||b.length>MAX_FILE)fail('Tệp XLSX không hợp lệ hoặc vượt 5 MB.');
 let end=-1;for(let p=b.length-22;p>=Math.max(0,b.length-65557);p--){if(u32(p)===0x06054b50&&p+22+u16(p+20)===b.length){end=p;break;}}
 if(end<0)fail('Không đọc được cấu trúc XLSX. Hãy lưu lại dưới dạng .xlsx.');
 const count=u16(end+10),size=u32(end+12),start=u32(end+16);
 if(u16(end+4)||u16(end+6)||u16(end+8)!==count||count>512||start+size!==end)fail('Tệp ZIP nhiều phần/ZIP64 hoặc quá phức tạp không được hỗ trợ.');
 const entries=new Map();let p=start;
 for(let i=0;i<count;i++){
  if(p+46>end||u32(p)!==0x02014b50)fail('Danh mục XLSX bị hỏng.');
  const flags=u16(p+8),method=u16(p+10),sum=u32(p+16),packed=u32(p+20),plain=u32(p+24),nl=u16(p+28),xl=u16(p+30),cl=u16(p+32),off=u32(p+42);
  const next=p+46+nl+xl+cl;if(next>end||u16(p+34))fail('Danh mục XLSX không hợp lệ.');
  const name=utf8.decode(b.subarray(p+46,p+46+nl));
  if(entries.has(name)||name.includes('\\')||name.split('/').includes('..')||name.startsWith('/'))fail('Đường dẫn XLSX không hợp lệ.');
  entries.set(name,{flags,method,sum,packed,plain,off});p=next;
 }
 if(p!==end)fail('Danh mục XLSX không nhất quán.');
 let total=0;
 return {has:n=>entries.has(n),async read(n){
  const e=entries.get(n);if(!e)fail('Thiếu thành phần XLSX: '+n);
  const {flags,method,sum,packed,plain,off}=e;
  if((flags&0x41)||![0,8].includes(method)||plain>MAX_XML||total+plain>16*1024*1024)fail('Tệp mã hóa hoặc dữ liệu giải nén quá lớn.');
  if(off+30>start||u32(off)!==0x04034b50||u16(off+8)!==method||u16(off+6)!==flags)fail('Thành phần XLSX bị hỏng.');
  const nl=u16(off+26),data=off+30+nl+u16(off+28);
  if(data+packed>start||utf8.decode(b.subarray(off+30,off+30+nl))!==n)fail('Thành phần XLSX không nhất quán.');
  let out;
  if(method===0)out=b.subarray(data,data+packed);
  else {
   if(typeof DecompressionStream!=='function')fail('Trình duyệt chưa hỗ trợ đọc Excel. Hãy dùng Chrome hoặc Edge mới.');
   const reader=new Blob([b.subarray(data,data+packed)]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
   const chunks=[];let length=0;
   try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>plain||length>MAX_XML){await reader.cancel();fail('Dữ liệu giải nén vượt giới hạn.');}chunks.push(value);}}finally{reader.releaseLock();}
   out=new Uint8Array(length);let o=0;for(const c of chunks){out.set(c,o);o+=c.length;}
  }
  if(out.length!==plain||crc(out)!==sum)fail('Tệp XLSX bị hỏng (CRC hoặc kích thước).');total+=plain;return out;
 }};
}
async function xml(z,path,namespace,root){
 const s=utf8.decode(await z.read(path));if(/<!\s*(DOCTYPE|ENTITY)/i.test(s))fail('Không chấp nhận khai báo DTD hoặc ENTITY.');
 const d=new DOMParser().parseFromString(s,'application/xml');if(d.getElementsByTagName('parsererror').length||d.documentElement.namespaceURI!==namespace||d.documentElement.localName!==root)fail('XML Excel không hợp lệ.');return d;
}
function textRuns(e){return direct(e,'t').map(t=>t.textContent).concat(direct(e,'r').flatMap(r=>direct(r,'t').map(t=>t.textContent))).join('');}
function cleanHeader(s){return s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/gi,'d').trim().toLowerCase().replace(/\s+/g,' ');}
function normalizeName(s){return s.normalize('NFC').trim();}
async function parse(file){
 if(!file||!/\.xlsx$/i.test(file.name))fail('Chỉ nhận tệp .xlsx (Excel Workbook). Không nhận .xls, .xlsm hoặc CSV.');
 if(file.size<22||file.size>MAX_FILE)fail('Tệp phải nhỏ hơn hoặc bằng 5 MB.');
 const z=zipReader(await file.arrayBuffer());
 const book=await xml(z,'xl/workbook.xml',ns,'workbook');
 const sheets=elements(book,'sheet');if(!sheets.length)fail('Excel không có trang tính.');
 const chosen=sheets.find(s=>s.getAttribute('name')==='Danh sach')||sheets[0];
 if(chosen.getAttribute('state')&&chosen.getAttribute('state')!=='visible')fail('Trang tính danh sách đang bị ẩn.');
 const relationships=await xml(z,'xl/_rels/workbook.xml.rels',pkg,'Relationships');
 const rel=Array.from(relationships.getElementsByTagNameNS(pkg,'Relationship')).find(r=>r.getAttribute('Id')===chosen.getAttributeNS(relns,'id'));
 if(!rel||rel.getAttribute('TargetMode')==='External'||rel.getAttribute('Type')!==relns+'/worksheet')fail('Không tìm được trang tính nội bộ.');
 let target=rel.getAttribute('Target')||'';target=target.startsWith('/')?target.slice(1):'xl/'+target;
 if(!/^xl\/worksheets\/[A-Za-z0-9_.-]+\.xml$/.test(target))fail('Đường dẫn trang tính không hỗ trợ.');
 const sheet=await xml(z,target,ns,'worksheet');
 if(elements(sheet,'mergeCell').length)fail('Không gộp ô trong trang danh sách.');
 if(elements(sheet,'f').length)fail('Không nhập ô công thức. Hãy dán giá trị (Paste Values) rồi lưu .xlsx.');
 let shared=[];
 if(z.has('xl/sharedStrings.xml')){const d=await xml(z,'xl/sharedStrings.xml',ns,'sst');shared=elements(d,'si').map(textRuns);}
 const rows=elements(sheet,'row');if(rows.length>MAX_ROWS)fail('Trang tính quá nhiều dòng. Chỉ giữ vùng danh sách.');
 const values=[];let prior=0;
 for(const row of rows){
  const r=Number(row.getAttribute('r'));if(!Number.isInteger(r)||r<=prior||r>MAX_ROWS)fail('Số dòng Excel không hợp lệ.');prior=r;
  const cells=new Map();
  for(const cell of direct(row,'c')){
   const ref=cell.getAttribute('r')||'',m=/^([A-Z]{1,3})([1-9]\d*)$/.exec(ref);if(!m||Number(m[2])!==r||cells.has(m[1]))fail('Tọa độ ô Excel không hợp lệ.');
   const t=cell.getAttribute('t')||'n',raw=direct(cell,'v')[0]?.textContent??'';let value='';
   if(t==='inlineStr')value=textRuns(direct(cell,'is')[0]||cell);
   else if(t==='s'){if(!/^\d+$/.test(raw)||Number(raw)>=shared.length)fail('Chuỗi Excel không hợp lệ.');value=shared[Number(raw)];}
   else if(t==='n'||t==='str')value=raw;
   else if(raw)fail('Ô '+ref+' không phải dữ liệu văn bản hoặc số thường.');
   cells.set(m[1],{value,t});
  }
  if(['1','true'].includes(row.getAttribute('hidden'))&&[...cells.values()].some(c=>c.value.trim()))fail('Dòng '+r+': đang bị ẩn. Hãy hiện tất cả dòng trước khi nhập.');
  values.push({r,cells});
 }
 const header=values.find(x=>x.r===1);if(!header)fail('Dòng 1 phải có tiêu đề STT và Họ và tên.');
 const a=cleanHeader(header.cells.get('A')?.value||''),bb=cleanHeader(header.cells.get('B')?.value||'');
 const isName=s=>['ho va ten','ho ten','ten ung vien','ho va ten ung vien'].includes(s);
 const numbered=a==='stt'&&isName(bb),nameOnly=isName(a)&&!bb;
 if(!numbered&&!nameOnly)fail('Sai tiêu đề: dòng 1 dùng A1=STT, B1=Họ và tên (hoặc chỉ A1=Họ và tên).');
 const names=[],dupes=new Map(),warnings=[];
 for(const {r,cells} of values){
  const a=cells.get('A'),b=cells.get('B');
  const extra=[...cells].some(([col,c])=>!(numbered?['A','B']:['A']).includes(col)&&c.value.trim());
  if(extra)fail('Dòng '+r+': có dữ liệu ngoài cột danh sách. Chỉ giữ STT và Họ và tên.');
  if(r===1)continue;
  const nameCell=numbered?b:a,raw=nameCell?.value??'',s=normalizeName(raw),stt=numbered?(a?.value??'').trim():'';
  if(!s&&!stt)continue;
  if(!s)fail('Dòng '+r+': thiếu họ và tên.');
  if(!['s','inlineStr','str'].includes(nameCell.t)||/[\u0000-\u001f\u007f\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(raw)||s.length>200)fail('Dòng '+r+': họ tên phải là văn bản 1–200 ký tự, không xuống dòng hoặc ký tự điều khiển.');
  if(numbered&&(!/^\d+$/.test(stt)||Number(stt)!==names.length+1))fail('Dòng '+r+': STT phải liên tục theo thứ tự 1, 2, 3… (mong đợi '+(names.length+1)+').');
  names.push(s);if(names.length>500)fail('Danh sách vượt quá 500 ứng viên.');
  const key=s.toLocaleLowerCase('vi').replace(/\s+/g,' ');const first=dupes.get(key);if(first)warnings.push('STT '+first+' và '+names.length+' có cùng họ tên.');else dupes.set(key,names.length);
 }
 if(!names.length)fail('Không có ứng viên.');return {names,warnings,sheet:chosen.getAttribute('name')||'Trang tính'};
}
function mount(form){
 const find=id=>form.querySelector('#'+id),input=find('rc84-file'),status=find('rc84-status'),preview=find('rc84-preview'),apply=find('rc84-apply'),cancel=find('rc84-cancel'),table=find('rc84-rows'),ack=find('rc84-ack'),ackLabel=find('rc84-ack-label'),target=find('new-candidates'),warning=find('rc84-warning'),select=find('new-select');
 const submit=form.querySelector('button[type=submit]');
 let pending=null,epoch=0,reading=false;
 const lockSubmit=()=>{submit.disabled=reading||pending!==null;};
 form.addEventListener('submit',e=>{if(reading||pending!==null){e.preventDefault();e.stopImmediatePropagation();say('Hãy hoàn tất hoặc hủy nhập Excel trước khi tạo phòng.',true);}},true);
 const say=(s,bad=false)=>{status.textContent=s;status.classList.toggle('rc84-error',bad);};
 const reset=()=>{pending=null;preview.hidden=true;table.replaceChildren();ack.checked=false;ackLabel.hidden=true;warning.textContent='';apply.disabled=true;reading=false;lockSubmit();};
 input.addEventListener('change',async()=>{const file=input.files[0],mine=++epoch;reset();if(!file){say('Chưa chọn tệp.');return;}reading=true;lockSubmit();say('Đang kiểm tra tệp…');try{
  const result=await parse(file);if(mine!==epoch||!form.isConnected)return;pending=result;reading=false;lockSubmit();
  const frag=document.createDocumentFragment();result.names.forEach((name,i)=>{const tr=document.createElement('tr');for(const value of [i+1,name]){const td=document.createElement('td');td.textContent=value;tr.append(td);}frag.append(tr);});table.append(frag);
  preview.hidden=false;ackLabel.hidden=!result.warnings.length;warning.textContent=result.warnings.length?'Có '+result.warnings.length+' trường hợp trùng tên: '+result.warnings.slice(0,5).join(' ')+' Hãy đối chiếu danh sách; không tự động xóa người trùng tên.':'';
  apply.disabled=!!result.warnings.length;say('Đã đọc '+result.names.length+' ứng viên · '+result.sheet+'. Chưa thay đổi danh sách hiện tại.');
 }catch(e){if(mine!==epoch||!form.isConnected)return;reset();say(e.message||'Không đọc được Excel.',true);}finally{if(mine===epoch)input.value='';}});
 ack.addEventListener('change',()=>{apply.disabled=!pending||(pending.warnings.length>0&&!ack.checked);});
 cancel.addEventListener('click',()=>{epoch++;input.value='';reset();say('Đã hủy xem trước. Danh sách hiện tại không đổi.');});
 apply.addEventListener('click',()=>{if(!pending||apply.disabled)return;const n=pending.names.length;target.value=pending.names.join('\n');target.dispatchEvent(new Event('input',{bubbles:true}));epoch++;reset();say('Đã nhập '+n+' ứng viên vào biểu mẫu. '+(Number(select.value)>n?'Số ứng viên được chọn đang vượt số lượng; hãy chỉnh lại. ':'')+'Chưa tạo phòng.');target.focus();});
}
window.RC84Excel=Object.freeze({mount,parse});
})();
