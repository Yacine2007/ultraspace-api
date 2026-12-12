/* UltraSpace: ربط الواجهة بالخادم */
const API='https://ultraspace-api.onrender.com';
let token=localStorage.getItem('us_api_session'),sock=null,feed=[],busy=false;
const cids={};
const keyOf=cid=>Object.keys(cids).find(k=>cids[k]===cid);

/* حذف بيانات النموذج التجريبي مرة واحدة */
if(!localStorage.getItem('us_v2')){
  Object.keys(localStorage).filter(k=>/^us_(t_|uposts|likes|likec|_peers|groups|stories)/.test(k)).forEach(k=>localStorage.removeItem(k));
  localStorage.setItem('us_v2','1');
}
POSTS.length=0;delete REPLY.support;delete REPLY.ai;

async function call(path,body){
  const r=await fetch(API+path,{method:body?'POST':'GET',headers:{...(token&&{Authorization:'Bearer '+token}),...(body&&{'Content-Type':'application/json'})},body:body&&JSON.stringify(body)});
  const d=await r.json().catch(()=>({}));
  if(r.status===401){token=null;localStorage.removeItem('us_api_session')}
  if(!r.ok)throw new Error(d.error||'Server error');
  return d;
}

async function start(){
  if(busy||!me||sock)return;
  busy=true;
  try{
    if(!token){
      const t=sessionStorage.getItem('bypro_app');
      if(!t){DB.set('session',null);$('#app').classList.add('no-nav');$('#auth').hidden=false;return}
      token=(await call('/auth/session',{token:t})).session;
      localStorage.setItem('us_api_session',token);
    }
    sock=io(API,{auth:{session:token}});
    sock.on('connect',sync);
    sock.on('connect_error',e=>{if(e.message==='unauthorized'){token=null;localStorage.removeItem('us_api_session');sock.close();sock=null;start()}});
    sock.on('message:new',async m=>{
      let k=keyOf(m.conversationId);
      if(!k){await sync();k=keyOf(m.conversationId);if(!k)return}
      put(k,m);
      if(m.senderId!==me.id){act(k);if(!isMuted(k))sndMsg();if(cur===k)sock.emit('seen',{conversationId:m.conversationId})}
    });
    let tt;
    sock.on('typing',d=>{const k=keyOf(d.conversationId);if(k){act(k,'typing…');clearTimeout(tt);tt=setTimeout(()=>act(k),3000)}});
    ['seen','react'].forEach(ev=>sock.on(ev,d=>{const k=keyOf(d.conversationId);if(k)load(k)}));
  }catch(e){toast('Connecting to server… '+e.message);setTimeout(start,8000)}
  finally{busy=false}
}

const msg=(k,m)=>({id:String(m._id),me:m.senderId===me.id?1:0,ts:+new Date(m.createdAt),type:'text',t:m.text,
  r:Object.keys(m.reactions||{}).length?'fa-heart':undefined,seen:m.seenBy?.includes(k)?[k]:undefined});
function redraw(k){if(cur===k)draw(1);else if(!cur&&tab==='chats')chats()}
function put(k,m){
  const T=thread(k),x=msg(k,m),i=T.findIndex(y=>y.id===x.id);
  if(i<0)T.push(x);else T[i]=x;
  save(k,T);
  if(cur===k){draw(i>=0);if(i<0)fresh(x.id)}else redraw(k);
}
async function load(k){
  if(!cids[k])return;
  try{save(k,(await call('/conversations/'+cids[k]+'/messages')).map(m=>msg(k,m)));redraw(k)}catch(e){console.warn(e.message)}
}
async function sync(){
  try{
    for(const c of await call('/conversations')){
      const o=c.members.find(x=>x&&x.id!==me.id);if(!o)continue;
      cids[o.id]=c.id;
      if(o.id!=='support'){const U=users();U[o.id]={...U[o.id],id:o.id,handle:o.handle,name:o.name,img:o.avatar};DB.set('users',U);addPeer(o.id)}
      await load(o.id);
    }
    await getPosts();
  }catch(e){console.warn(e.message)}
}
async function convo(k){
  if(!cids[k])cids[k]=(await call('/conversations',{handle:k==='support'?'support':users()[k].handle})).id;
  return cids[k];
}

/* المنشورات */
async function getPosts(){feed=await call('/posts');if(!cur&&tab==='posts')posts()}
posts=function(){
  $('#main').innerHTML=`<div class="wrap">${feed.map(p=>{const o=OFFICIAL[p.by]||{name:'User'};return `<article class="post">
    <div class="ph">${av(o)}<div style="flex:1"><b>${esc(o.name)}${vb(o)}</b><small>${ago(p)}</small></div></div>
    <div class="pb">${esc(p.text||'')}</div>${p.img?`<img class="pi" src="${esc(p.img)}" loading="lazy" alt="">`:''}
    <div class="pa"><button class="${p.liked?'liked':''}" data-l="${p.id}"><i class="fa-${p.liked?'solid':'regular'} fa-heart"></i>${p.likes}</button>
    <button data-s="${p.id}"><i class="fa-solid fa-share-nodes"></i>Share</button></div></article>`}).join('')||'<div class="empty">No posts yet</div>'}</div>`;
  $$('[data-l]').forEach(b=>b.onclick=async()=>{try{await call('/posts/'+b.dataset.l+'/like',{});sndReact();await getPosts()}catch(e){toast(e.message)}});
  $$('[data-s]').forEach(b=>b.onclick=()=>externalShare(feed.find(p=>p.id===b.dataset.s).text));
};
refreshPosts=()=>getPosts().then(()=>toast('Updated')).catch(e=>toast(e.message));
$('#rf').onclick=()=>refreshPosts();

/* المحادثات */
const soon='<span style="color:#ffc83d;font-weight:600">● Under development</span>';
const chats0=chats,hdr0=hdr,open0=open,bars0=bars,sheet0=sheet;
chats=function(){chats0();const s=$('[data-c="ai"] .m span');if(s)s.innerHTML=soon};
hdr=function(){hdr0();if(cur==='ai')$('#csub').innerHTML=$('#csubD').innerHTML=soon};
bars=function(){bars0();if(cur==='ai')$('#bar').hidden=true};
open=function(k){
  open0(k);
  if(k==='ai')return save(k,[{id:'soon',type:'sys',t:'Ultraspace AI is under development.'}]);
  convo(k).then(id=>{sock?.emit('seen',{conversationId:id});return load(k)}).catch(e=>toast(e.message));
};
sheet=(t,items,top)=>sheet0(t,items.filter(i=>!['New group','Delete chat'].includes(i.t)),top);

add=function(o,k=cur){
  if(k==='ai'||o.type&&o.type!=='text')return;
  convo(k).then(id=>{
    if(!sock?.connected)throw new Error('Not connected');
    sock.timeout(20000).emit('message:send',{conversationId:id,text:o.t},(err,r)=>{
      if(err||r.error){toast(r?.error||'Message not sent');if(cur===k){$('#mi').value=o.t;tgl()}return}
      put(k,r.message);
    });
  }).catch(e=>{toast(e.message);if(cur===k){$('#mi').value=o.t;tgl()}});
};
react=function(id){const k=cur;closePop();if(cids[k])sock?.emit('react',{conversationId:cids[k],messageId:id});sndReact()};
let typed=0;
$('#mi').addEventListener('input',()=>{if(cids[cur]&&Date.now()-typed>2000){typed=Date.now();sock?.emit('typing',{conversationId:cids[cur]})}});
/* إخفاء ما لا يدعمه الخادم بعد: تعديل وحذف ورد */
new MutationObserver(()=>$$('#pop .it').forEach(b=>{if(/^(Reply|Edit|Delete)$/.test(b.textContent.trim()))b.remove()})).observe($('#pop'),{childList:true});

$('#dgo').onclick=async()=>{
  const h=$('#du').value.trim().replace(/^@/,'').toLowerCase(),e=$('#derr');
  if(h==='support'||h==='ultraspace_ai'){closeD();return open(h==='support'?h:'ai')}
  try{
    const u=await call('/users/'+encodeURIComponent(h));
    if(u.id===me.id)return e.textContent='That is your own account.';
    const U=users();U[u.id]={...U[u.id],id:u.id,handle:u.handle,name:u.name,img:u.avatar};DB.set('users',U);
    addPeer(u.id);closeD();chats();open(u.id);
  }catch(x){e.textContent=x.message}
};

document.addEventListener('click',e=>{if(e.target.closest('#lo')){
  Object.keys(localStorage).filter(k=>/^us_(api_session|t_|_peers)/.test(k)).forEach(k=>localStorage.removeItem(k));sock?.close();
}},true);

const signIn0=signIn;
signIn=u=>{signIn0(u);start()};
if(me){go('posts',false);start()}
