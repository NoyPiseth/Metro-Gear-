// E-commerce with Server-Side Rendering: every page is built as HTML on the server (Express) and sent ready to display.
const express=require('express'),{Pool}=require('pg'),crypto=require('crypto'),path=require('path'),fs=require('fs');
// Load a local .env file if present (for running on your own computer; on Render use the Environment tab instead)
try{for(const l of fs.readFileSync(path.join(__dirname,'.env'),'utf8').split(/\r?\n/)){const m=l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);if(m&&!(m[1] in process.env))process.env[m[1]]=m[2].replace(/^["']|["']$/g,'')}}catch(e){}
const SHOP=process.env.SHOP_NAME||'Metro Gear',SHOP_PHONE=process.env.SHOP_PHONE||'099986184',PROD=process.env.NODE_ENV=='production',PORT=process.env.PORT||3000;
const db=new Pool({connectionString:process.env.DATABASE_URL,ssl:{rejectUnauthorized:false}});
db.on('error',error=>console.error('Unexpected PostgreSQL pool error:',error));
async function initDb(){
 await db.query(`
CREATE TABLE IF NOT EXISTS products(id SERIAL PRIMARY KEY,name TEXT NOT NULL,description TEXT,price REAL NOT NULL,stock INTEGER NOT NULL DEFAULT 0,image_url TEXT,status TEXT NOT NULL DEFAULT 'active',category TEXT NOT NULL DEFAULT 'General',purchase_price REAL NOT NULL DEFAULT 0,free_delivery_count INTEGER NOT NULL DEFAULT 0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS free_delivery_count INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS orders(id SERIAL PRIMARY KEY,token TEXT UNIQUE,customer_name TEXT,email TEXT,phone TEXT,address TEXT,total REAL,delivery_fee REAL NOT NULL DEFAULT 0,payment TEXT DEFAULT 'KHQR',payment_status TEXT,created_at TEXT);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_fee REAL NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS order_items(id SERIAL PRIMARY KEY,order_id INTEGER,product_id INTEGER,name TEXT,price REAL,qty INTEGER,purchase_price REAL);
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS purchase_price REAL;
UPDATE order_items oi SET purchase_price=p.purchase_price FROM products p WHERE oi.product_id=p.id AND oi.purchase_price IS NULL;
CREATE TABLE IF NOT EXISTS carts(cid TEXT,product_id INTEGER,qty INTEGER,PRIMARY KEY(cid,product_id));
CREATE TABLE IF NOT EXISTS users(email TEXT PRIMARY KEY,name TEXT NOT NULL,salt TEXT NOT NULL,hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'customer');
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,email TEXT NOT NULL,created BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS product_images(id SERIAL PRIMARY KEY,product_id INTEGER NOT NULL,url TEXT NOT NULL,sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS expenses(id SERIAL PRIMARY KEY,title TEXT NOT NULL,amount NUMERIC(10,2) NOT NULL DEFAULT 0,expense_date DATE NOT NULL DEFAULT CURRENT_DATE,created_at TIMESTAMPTZ DEFAULT NOW());`);
 const{rows:reportTableRows}=await db.query("SELECT to_regclass('public.report_other_entries') IS NOT NULL AS exists");
 if(!reportTableRows[0].exists){
  await db.query(fs.readFileSync(path.join(__dirname,'migrations','001-report-other-entries.sql'),'utf8'))
 }
 await db.query(`
ALTER TABLE report_other_entries ADD COLUMN IF NOT EXISTS brand VARCHAR(255);
UPDATE report_other_entries SET brand='Metro Gear' WHERE brand IS NULL OR BTRIM(brand)='';
ALTER TABLE report_other_entries ALTER COLUMN brand SET DEFAULT 'Metro Gear';
ALTER TABLE report_other_entries ALTER COLUMN brand SET NOT NULL;
ALTER TABLE IF EXISTS other_expenses ADD COLUMN IF NOT EXISTS brand VARCHAR(255);`);
 await db.query(`
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_image_url_path_check;
ALTER TABLE product_images DROP CONSTRAINT IF EXISTS product_images_url_path_check;`);
 const{rows}=await db.query('SELECT COUNT(*) c FROM products');
 if(!Number(rows[0].c)){
  const seed=[['Laptop Pro 15','Fast 15-inch laptop with 16GB RAM, 512GB SSD and a sharp Retina display. Great for study, work and design.',999,5,'laptop','Electronics',780],['Wireless Earbuds','Noise-cancelling earbuds with a charging case that has a touch display. Up to 20 hours of battery in total.',45,30,'earbuds','Electronics',28],['Phone Case','Shock-proof silicone case with sparkly 3D flower decoration. Fits most modern phones.',9.5,100,'case','Accessories',4],['Cotton T-Shirt','Soft 180gsm classic cotton T-shirt. Comfortable for every day, available in five colours.',14,40,'tshirt','Clothing',7],['Running Shoes','Lightweight running shoes with a cushioned sole and a grippy outsole for roads and trails.',65,12,'shoes','Clothing',38],['Kampot Pepper 100g','Famous Cambodian fermented Kampot black pepper, vacuum packed to keep it fresh. 100g.',6,60,'pepper','Food',3],['Coffee Beans 500g','Medium roast whole coffee beans, locally grown and small-batch roasted. 500g.',18,3,'coffee','Food',11],['Backpack','Water-resistant travel backpack with a laptop sleeve and many compartments for your essentials.',32,20,'backpack','Accessories',19]];
  for(const p of seed)await db.query('INSERT INTO products(name,description,price,stock,image_url,category,purchase_price) VALUES($1,$2,$3,$4,$5,$6,$7)',[p[0],p[1],p[2],p[3],'/img/'+p[4]+'.webp',p[5],p[6]]);
 }
}
/* ---------- helpers ---------- */
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),M=n=>'$'+Number(n).toFixed(2),r2=n=>Math.round(n*100)/100;
const int=(v,d=0)=>{const n=parseInt(v,10);return Number.isFinite(n)?n:d};
const validDate=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&v.slice(0,4)!=='0000'&&!Number.isNaN(Date.parse(v))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const safeNextPath=value=>{const target=String(value||'');return target.startsWith('/')&&!target.startsWith('//')&&!target.includes('\\')?target:'/'};
const cartReturnPath=req=>{const url=new URL(req.originalUrl,'http://localhost');url.searchParams.delete('msg');return safeNextPath(url.pathname+url.search)};
const messageUrl=(url,message)=>`${url}${url.includes('?')?'&':'?'}msg=${encodeURIComponent(message)}`;
const cookie=(req,k)=>(req.headers.cookie||'').split(';').map(s=>s.trim().split('=')).find(a=>a[0]==k)?.[1];
const setCookie=(res,k,v,o)=>res.append('Set-Cookie',`${k}=${v}; HttpOnly; Path=/; ${o}${PROD?'; Secure':''}`);
const fmt=iso=>new Date(iso).toLocaleString('en-GB',{timeZone:process.env.SHOP_TZ||'Asia/Phnom_Penh',dateStyle:'medium',timeStyle:'short'});
const flash=req=>req.query.msg?`<p class="flash" role="status">${esc(req.query.msg)}</p>`:'';
const stockTxt=s=>s<=0?'<span class="stock-out">អស់ស្តុក</span>':'<span class="stock-in">មានក្នុងស្តុក</span>';
const deliveryTiers=[
 {label:'អត់ Free សេវាដឹក',color:'#EF4444'},
 {label:'Free សេវាដឹក',color:'#10B981'},
 {label:'ទិញចាប់ពី 2 មុខ Free សេវាដឹក',color:'#F59E0B'}
];
const deliveryTier=p=>deliveryTiers[Number(p.free_delivery_count)]||deliveryTiers[0];
const deliveryTag=p=>`<span class="delivery-tier delivery-tier-${deliveryTiers.indexOf(deliveryTier(p))}">${deliveryTier(p).label}</span>`;
async function cartItems(cid){const{rows}=await db.query("SELECT p.id,p.name,p.price,p.stock,p.image_url,p.free_delivery_count,c.qty FROM carts c JOIN products p ON p.id=c.product_id WHERE c.cid=$1 AND p.status='active' ORDER BY p.id",[cid]);return rows}
const sum=it=>r2(it.reduce((a,i)=>a+i.price*i.qty,0));
const DELIVERY_FEE=1.5;
function calculateDeliveryFee(items){
 const hasInstantFree=items.some(item=>Number(item.free_delivery_count)===1&&Number(item.qty)>=1);
 const tierTwoQuantity=items.reduce((qty,item)=>Number(item.free_delivery_count)===2?qty+Math.max(0,Number(item.qty)||0):qty,0);
 return hasInstantFree||tierTwoQuantity>=2?0:DELIVERY_FEE
}
async function mergeGuestCart(guestCid,email){const key='u:'+email;if(guestCid===key)return;
 const{rows:items}=await db.query('SELECT product_id,qty FROM carts WHERE cid=$1',[guestCid]);
 for(const i of items){
  const{rows:pRows}=await db.query('SELECT stock FROM products WHERE id=$1',[i.product_id]);
  const stock=pRows[0]?.stock||0;
  const{rows:cRows}=await db.query('SELECT qty FROM carts WHERE cid=$1 AND product_id=$2',[key,i.product_id]);
  const have=cRows[0]?.qty||0;
  const qty=Math.min(stock,have+i.qty);
  if(qty>0)await db.query('INSERT INTO carts VALUES($1,$2,$3) ON CONFLICT(cid,product_id) DO UPDATE SET qty=EXCLUDED.qty',[key,i.product_id,qty])}
 await db.query('DELETE FROM carts WHERE cid=$1',[guestCid])}

/* ---------- accounts & sessions ---------- */
const pwHash=(pw,salt)=>crypto.scryptSync(String(pw),salt,32).toString('hex');
function verifyPassword(password,user){
 if(typeof user.salt!=='string'||typeof user.hash!=='string'||!/^[a-f0-9]{64}$/i.test(user.hash))return false;
 const actual=Buffer.from(pwHash(password,user.salt),'hex'),expected=Buffer.from(user.hash,'hex');
 return actual.length===expected.length&&crypto.timingSafeEqual(actual,expected)
}
const SESSION_MS=288e5;
async function startSession(res,email){const tk=crypto.randomBytes(24).toString('hex');
 await db.query('INSERT INTO sessions(token,email,created) VALUES($1,$2,$3)',[tk,email,Date.now()]);
 setCookie(res,'sid',tk,'SameSite=Lax; Max-Age=28800');return tk}
const checkoutFailure=message=>Object.assign(new Error(message),{checkoutFailure:true});
async function loadUser(req){const t=cookie(req,'sid');if(!t)return null;
 const{rows:sRows}=await db.query('SELECT * FROM sessions WHERE token=$1',[t]);
 const s=sRows[0];
 if(!s||Date.now()-Number(s.created)>SESSION_MS)return null;
 const{rows:uRows}=await db.query('SELECT email,name,role FROM users WHERE email=$1',[s.email]);
 return uRows[0]||null}
const requireAdmin=(req,res,next)=>req.user?.role=='admin'?next():res.redirect('/login?msg='+encodeURIComponent('Admins only')+'&next=/admin/dashboard');
const requireAdminApi=(req,res,next)=>req.user?.role=='admin'?next():res.status(403).json({error:'Admins only'});
async function seedAdmin(){
 const{rows}=await db.query("SELECT 1 FROM users WHERE role='admin'");
 if(rows.length)return;
 const email=(process.env.ADMIN_USER||'admin').includes('@')?process.env.ADMIN_USER:(process.env.ADMIN_USER||'admin')+'@'+SHOP.toLowerCase().replace(/[^a-z0-9]+/g,'')+'.local';
 const pass=process.env.ADMIN_PASSWORD||'admin123';
 if(!process.env.ADMIN_PASSWORD)console.warn('WARNING: default admin password in use. Set ADMIN_PASSWORD before going public.');
 const salt=crypto.randomBytes(16).toString('hex');
 await db.query('INSERT INTO users(email,name,salt,hash,role) VALUES($1,$2,$3,$4,$5)',[email,'Admin',salt,pwHash(pass,salt),'admin']);
 console.log('Admin account ready:',email)}

const STYLE_URL='/style.css?v=20261206-admin-responsive-v2';
const floatingCart=req=>`<a class="floating-cart" href="/cart" aria-label="Shopping cart, ${req.cartCount} items"><span class="floating-cart-label">Cart</span><span class="floating-cart-button"><svg width="29" height="29" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h2l2.2 11.1a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 1.9-1.4L22 8H6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="10" cy="20" r="1.5" fill="currentColor"/><circle cx="18" cy="20" r="1.5" fill="currentColor"/></svg><span class="cart-count" aria-hidden="true">${req.cartCount}</span></span></a>`;
const cartScript=`<script>
const showCartMessage=message=>{
 let toast=document.querySelector('.cart-toast');
 if(!toast){
  toast=document.createElement('div');
  toast.className='cart-toast';
  toast.setAttribute('role','status');
  toast.setAttribute('aria-live','polite');
  document.body.appendChild(toast)
 }
 toast.textContent=message;
 toast.hidden=false;
 clearTimeout(toast.hideTimer);
 toast.hideTimer=setTimeout(()=>{toast.hidden=true},3000)
};
const submitCartForm=async form=>{
 if(form.dataset.busy==='true')return;
 const action=new URL(form.action,location.href);
 const isAdd=action.pathname==='/cart/add';
 const isUpdate=action.pathname==='/cart/update';
 if(action.origin!==location.origin||(!isAdd&&!isUpdate))return;
 const input=isUpdate?form.querySelector('input[name="qty"]'):null;
 if(input&&(!input.value||Number(input.value)<1)){input.reportValidity();return}
 const payload=new URLSearchParams(new FormData(form));
 const button=form.querySelector('button');
 const buttonLabel=button?.textContent||'Add to Cart';
 form.dataset.busy='true';
 if(button){button.disabled=true;button.textContent='Adding...'}
 if(input)input.disabled=true;
 try{
  const response=await fetch(action.href,{
   method:'POST',
   headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},
   body:payload,
   credentials:'same-origin'
  });
  let result;
  try{result=await response.json()}
  catch(error){throw new Error('Could not read the cart response. Please try again.')}
  if(!response.ok)throw new Error(result.message||'Could not add that item to your cart.');
  document.querySelectorAll('.cart-count').forEach(count=>{count.textContent=String(result.cartCount)});
  document.querySelectorAll('.floating-cart').forEach(cart=>{cart.setAttribute('aria-label','Shopping cart, '+result.cartCount+' items')});
  if(isUpdate){
   const row=form.closest('[data-cart-row]');
   if(result.removed){
    row?.remove();
    if(!document.querySelector('[data-cart-row]')){location.reload();return}
   }else{
    if(input){input.value=String(result.qty);input.defaultValue=String(result.qty)}
    const lineSubtotal=row?.querySelector('[data-line-subtotal]');
    if(lineSubtotal)lineSubtotal.textContent=result.lineSubtotal
   }
   const subtotal=document.querySelector('[data-cart-subtotal]');
   const delivery=document.querySelector('[data-cart-delivery]');
   const total=document.querySelector('[data-cart-total]');
   if(subtotal)subtotal.textContent=result.subtotal;
   if(delivery)delivery.textContent=result.delivery;
   if(total)total.textContent=result.total
  }
  showCartMessage(result.message)
 }catch(error){
  if(input)input.value=input.defaultValue;
  showCartMessage(error instanceof Error?error.message:'Could not update your cart.')
 }finally{
  delete form.dataset.busy;
  if(input)input.disabled=false;
  if(button){button.disabled=false;button.textContent=buttonLabel}
 }
};
document.addEventListener('submit',event=>{
 const form=event.target;
 if(!(form instanceof HTMLFormElement))return;
 const action=new URL(form.action,location.href);
 if(action.origin!==location.origin||!['/cart/add','/cart/update'].includes(action.pathname))return;
 event.preventDefault();
 submitCartForm(form)
});
document.addEventListener('change',event=>{
 const input=event.target;
 if(!(input instanceof HTMLInputElement)||!input.matches('.cart-quantity'))return;
 const form=input.form;
 if(form)submitCartForm(form)
});
document.addEventListener('click',event=>{
 const arrow=event.target instanceof Element?event.target.closest('.gallery-arrow'):null;
 const thumb=event.target instanceof Element?event.target.closest('.gthumb'):null;
 if(!arrow&&!thumb)return;
 const main=document.querySelector('#mainImg');
 const images=Array.from(document.querySelectorAll('.gthumb'));
 if(!main||!images.length)return;
 let src;
 if(thumb)src=thumb.src;
 else{
  const current=images.findIndex(image=>image.src===main.src);
  const step=Number(arrow.dataset.galleryStep)||1;
  src=images[(current+step+images.length)%images.length].src
 }
 if(src===main.src)return;
 images.forEach(image=>{
  const active=image.src===src;
  image.classList.toggle('is-active',active);
  if(active)image.setAttribute('aria-current','true');
  else image.removeAttribute('aria-current')
 });
 const restore=()=>{main.style.opacity='1'};
 main.style.opacity='0.35';
 main.addEventListener('load',restore,{once:true});
 main.addEventListener('error',restore,{once:true});
 main.src=src
});
document.addEventListener('click',event=>{
 if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
 const link=event.target instanceof Element?event.target.closest('a[href^="/product/"]'):null;
 if(!link||!new URL(link.href,location.href).searchParams.has('returnTo'))return;
 history.scrollRestoration='manual';
 sessionStorage.setItem('product-list-return-url',location.pathname+location.search);
 sessionStorage.setItem('product-list-return-scroll',String(window.scrollY))
});
window.addEventListener('pageshow',()=>{
 if(sessionStorage.getItem('product-list-return-url')!==location.pathname+location.search)return;
 const scrollY=Number(sessionStorage.getItem('product-list-return-scroll'));
 sessionStorage.removeItem('product-list-return-url');
 sessionStorage.removeItem('product-list-return-scroll');
 if(Number.isFinite(scrollY))requestAnimationFrame(()=>{
  window.scrollTo(0,scrollY);
  history.scrollRestoration='auto'
 })
});
</script>`;
const page=(req,title,body,head='')=>`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} | ${esc(SHOP)}</title><link rel="stylesheet" href="${STYLE_URL}">${head}</head><body>
<header><div class="wrap"><a class="brand" href="/" style="display:inline-flex;align-items:center;gap:10px"><img src="/img/Metro%20Gear.png" alt="${esc(SHOP)}" style="height:40px;width:auto;max-height:40px;object-fit:contain;border-radius:6px;display:inline-block;vertical-align:middle"><span>${esc(SHOP)}</span></a><nav><a href="/">Home</a>${req.user?(req.user.role=='admin'?`<a href="/admin/dashboard">Admin panel</a>`:`<a href="/my-orders">My Orders</a>`)+`<form method="post" action="/logout" style="margin:0"><button>Log out (${esc(req.user.name)})</button></form>`:`<a href="/login">Log in</a>`}</nav></div></header><main class="wrap">${flash(req)}${body}</main><footer class="wrap">&copy; ${esc(SHOP)}</footer>${cartScript}${floatingCart(req)}</body></html>`;
const apage=(req,title,body)=>`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} | Admin</title><link rel="stylesheet" href="${STYLE_URL}"></head><body>
<header class="no-print"><div class="wrap"><a class="brand" href="/admin/dashboard"><img src="/img/Metro%20Gear.png" alt="${esc(SHOP)}" style="height:40px;width:auto;max-height:40px;object-fit:contain;border-radius:6px;display:inline-block;vertical-align:middle"> Admin</a><nav><a href="/admin/dashboard">Dashboard</a><a href="/admin/products">Products</a><a href="/admin/orders">Order history</a><a href="/admin/reports">Reports</a><a href="/" target="_blank" rel="noopener">View shop</a><form method="post" action="/logout" style="margin:0"><button>Log out</button></form></nav></div></header><main class="wrap">${flash(req)}${body}</main></body></html>`;
const adminToastScript=`<script>
window.showAdminToast=(message,isError=false)=>{
 let toast=document.querySelector('.admin-toast');
 if(!toast){toast=document.createElement('div');toast.className='admin-toast';toast.setAttribute('role','status');toast.setAttribute('aria-live','polite');document.body.appendChild(toast)}
 toast.textContent=message;toast.classList.toggle('is-error',isError);toast.hidden=false;clearTimeout(toast.hideTimer);toast.hideTimer=setTimeout(()=>{toast.hidden=true},2800)
};
</script>`;
const orderStatusScript=`<script>
async function updateOrderStatus(select){
 const previous=select.dataset.savedStatus,status=select.value;
 select.disabled=true;
 try{
  const response=await fetch('/api/orders/'+encodeURIComponent(select.dataset.orderId)+'/status',{method:'PATCH',headers:{'Content-Type':'application/json',Accept:'application/json'},credentials:'same-origin',body:JSON.stringify({status})});
  let result;
  try{result=await response.json()}catch(error){throw new Error('Could not read the status response.')}
  if(!response.ok)throw new Error(result.error||'Could not update order status.');
  select.dataset.savedStatus=result.status;
  window.showAdminToast('Order #'+select.dataset.orderId+' status updated to '+result.status)
 }catch(error){
  select.value=previous;
  window.showAdminToast(error instanceof Error?error.message:'Could not update order status.',true)
 }finally{select.disabled=false}
}
</script>`;

const app=express();app.disable('x-powered-by');app.set('trust proxy',1);
app.use((req,res,next)=>{res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin'});next()});
app.use(express.static(path.join(__dirname,'public'),{maxAge:'1h'}));app.use(express.json({limit:'32kb'}));app.use(express.urlencoded({extended:false,limit:'15mb'}));
app.use('/uploads',express.static(path.join(__dirname,'uploads'),{maxAge:'1h'}));
app.use(async(req,res,next)=>{try{let c=cookie(req,'cid');if(!/^[a-f0-9]{32}$/.test(c||'')){c=crypto.randomBytes(16).toString('hex');setCookie(res,'cid',c,'SameSite=Lax; Max-Age=2592000')}
 req.cid=c;req.user=await loadUser(req);req.ck=req.user?'u:'+req.user.email:c;
 const{rows}=await db.query('SELECT COALESCE(SUM(qty),0) n FROM carts WHERE cid=$1',[req.ck]);
 req.cartCount=Number(rows[0].n);next()}catch(e){next(e)}});

/* ---------- PUBLIC PAGES ---------- */
const card=(p,returnTo='/')=>`<article class="card"><a href="/product/${p.id}?returnTo=${encodeURIComponent(returnTo)}"><img src="${esc(p.image_url||'/img/none.svg')}" alt="${esc(p.name)}" loading="lazy"></a><h3><a href="/product/${p.id}?returnTo=${encodeURIComponent(returnTo)}">${esc(p.name)}</a></h3><div class="price">${M(p.price)}</div><div>${stockTxt(p.stock)}</div>
<div class="row"><a class="btn ghost" href="/product/${p.id}?returnTo=${encodeURIComponent(returnTo)}">View Details</a><form method="post" action="/cart/add"><input type="hidden" name="id" value="${p.id}"><input type="hidden" name="qty" value="1"><input type="hidden" name="returnTo" value="${esc(returnTo)}"><button ${p.stock>0?'':'disabled'}>Add to Cart</button></form></div></article>`;
app.get('/',async(req,res,next)=>{try{const q=String(req.query.q||'').trim(),cat=String(req.query.cat||'').trim(),sortParam=String(req.query.sort||'').trim(),sort=['new','name','low','high'].includes(sortParam)?sortParam:'name';
 const maxRaw=String(req.query.max||'').trim(),max=maxRaw!==''?Number(maxRaw):NaN;
 const{rows:catRows}=await db.query("SELECT DISTINCT category FROM products WHERE status='active' ORDER BY category");
 const cats=catRows.map(r=>r.category);
 const where=["status='active'"],args=[];
 if(q){args.push('%'+q+'%','%'+q+'%');where.push(`(name ILIKE $${args.length-1} OR description ILIKE $${args.length})`)}
 if(cat){args.push(cat);where.push(`category=$${args.length}`)}
 if(Number.isFinite(max)&&max>=0){args.push(max);where.push(`price<=$${args.length}`)}
 const order={new:"CASE WHEN REGEXP_REPLACE(LOWER(category), '[^a-z0-9]', '', 'g') IN ('powerbank','powerbanks') THEN 0 ELSE 1 END, LOWER(category) ASC, id DESC",name:'LOWER(name) ASC, name ASC, id ASC',low:'price ASC',high:'price DESC'}[sort];
 const{rows:l}=await db.query(`SELECT id,name,price,stock,category,image_url,free_delivery_count AS free_delivery_tier FROM products WHERE ${where.join(' AND ')} ORDER BY ${order}`,args);
 if(sort==='name')l.sort((a,b)=>a.name.localeCompare(b.name,'km',{numeric:true}));
 const qs=k=>esc(k=='q'?q:k=='cat'?cat:k=='max'?(maxRaw!==''&&Number.isFinite(max)?max:''):sortParam);
 const bar=`<form class="bar" method="get" action="/"><input type="search" name="q" placeholder="ស្វែងរកផលិតផល..." aria-label="ស្វែងរកផលិតផល" value="${qs('q')}">
<select name="cat" aria-label="ប្រភេទ" onchange="this.form.submit()"><option value="">ប្រភេទទាំងអស់</option>${cats.map(c=>`<option value="${esc(c)}" ${cat==c?'selected':''}>${esc(c)}</option>`).join('')}</select>
<input type="number" name="max" min="0" step="0.01" placeholder="តម្លៃអតិបរមា $" aria-label="តម្លៃអតិបរមា" value="${qs('max')}" style="width:130px">
<select name="sort" aria-label="តម្រៀប" onchange="this.form.submit()"><option value="name" ${sort=='name'?'selected':''}>Name (A–Z)</option><option value="new" ${sort=='new'?'selected':''}>Newest</option><option value="low" ${sort=='low'?'selected':''}>តម្លៃ៖ ទាប ទៅ ខ្ពស់</option><option value="high" ${sort=='high'?'selected':''}>តម្លៃ៖ ខ្ពស់ ទៅ ទាប</option></select>
<button class="btn ghost">Apply</button></form>`;
 res.send(page(req,'Our products',`<h1>Our products</h1>${bar}<div class="grid product-grid">${l.map(p=>card(p,cartReturnPath(req))).join('')||'<p>No products match. Clear a filter and try again.</p>'}</div>`,`<meta name="description" content="Shop online at ${esc(SHOP)}">`))
}catch(e){next(e)}});

app.get('/api/products',async(req,res,next)=>{try{
 const{rows}=await db.query(`SELECT id,name,price,stock,category,image_url,free_delivery_count AS free_delivery_tier
 FROM products
 WHERE status='active'
 AND char_length(COALESCE(description,''))<=2000
 ORDER BY LOWER(name),id`);
 res.json(rows)
}catch(e){next(e)}});

async function productImages(id,cover){const{rows}=await db.query('SELECT url FROM product_images WHERE product_id=$1 ORDER BY sort,id',[id]);
 return[...new Set([cover,...rows.map(r=>r.url)].filter(Boolean))]}
app.get('/product/:id',async(req,res,next)=>{try{
 const{rows}=await db.query("SELECT * FROM products WHERE id=$1 AND status='active'",[int(req.params.id)]);
 const p=rows[0];if(!p)return notFound(req,res);
 const baseUrl=process.env.BASE_URL||`${req.protocol}://${req.get('host')}`,url=baseUrl+'/product/'+p.id;
 const img=p.image_url&&!IMAGE_DATA_RE.test(p.image_url)?(/^https?:/i.test(p.image_url)?p.image_url:baseUrl+p.image_url):'',u=encodeURIComponent(url);
 const imgs=await productImages(p.id,p.image_url);if(!imgs.length)imgs.push('/img/none.svg');
 res.send(page(req,p.name,`<p><button type="button" class="back-products" onclick="window.history.back()">&larr; Back to products</button></p><div class="two"><div><div class="product-gallery" aria-label="Product photos"><img id="mainImg" src="${esc(imgs[0])}" alt="${esc(p.name)}" style="width:100%;border-radius:10px;aspect-ratio:1/1;object-fit:cover">
${imgs.length>1?`<button type="button" class="gallery-arrow gallery-prev" data-gallery-step="-1" aria-label="Previous photo"><svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button><button type="button" class="gallery-arrow gallery-next" data-gallery-step="1" aria-label="Next photo"><svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`:''}
</div>
${imgs.length>1?`<div class="row gallery-thumbnails" style="margin-top:8px">${imgs.map((u2,index)=>`<img src="${esc(u2)}" alt="" class="thumb gthumb${index===0?' is-active':''}" ${index===0?'aria-current="true"':''} style="width:56px;height:56px;cursor:pointer">`).join('')}</div>`:''}
</div><div>
<h1>${esc(p.name)}</h1><div class="product-badges"><span class="tag">${esc(p.category||'General')}</span>${deliveryTag(p)}</div><div class="price" style="font-size:26px">${M(p.price)}</div><p>${stockTxt(p.stock)}</p><p style="white-space:pre-line">${esc(p.description)}</p>
<form method="post" action="/cart/add"><input type="hidden" name="id" value="${p.id}"><input type="hidden" name="returnTo" value="${esc(cartReturnPath(req))}"><label for="q">Quantity</label><div class="row"><input id="q" type="number" name="qty" value="1" min="1" max="${Math.max(1,p.stock)}" ${p.stock>0?'':'disabled'}><button class="acc" ${p.stock>0?'':'disabled'}>Add to Cart</button></div></form>
<h2>Share this product</h2><div class="row"><a class="btn fb" target="_blank" rel="noopener" href="https://www.facebook.com/sharer/sharer.php?u=${u}">Share on Facebook</a><a class="btn tg" target="_blank" rel="noopener" href="https://t.me/share/url?url=${u}&text=${encodeURIComponent(p.name)}">Share on Telegram</a></div></div></div>`,
 `<meta name="description" content="${esc((p.description||'').slice(0,150))}"><meta property="og:type" content="product"><meta property="og:title" content="${esc(p.name)}"><meta property="og:description" content="${esc((p.description||'').slice(0,150))}"><meta property="og:url" content="${esc(url)}">${img?`<meta property="og:image" content="${esc(img)}">`:''}<link rel="canonical" href="${esc(url)}">`))
}catch(e){next(e)}});

app.post('/cart/add',async(req,res,next)=>{try{
 const returnTo=safeNextPath(req.body.returnTo);
 const wantsJson=req.get('accept')?.includes('application/json');
 const respond=(status,message,cartCount=req.cartCount)=>wantsJson?res.status(status).json({message,cartCount}):res.redirect(messageUrl(returnTo,message));
 const{rows}=await db.query("SELECT id,stock,status FROM products WHERE id=$1 AND status='active'",[int(req.body.id)]);
 const p=rows[0];
 if(!p||p.stock<1)return respond(400,'That product is not available');
 const{rows:cRows}=await db.query('SELECT qty FROM carts WHERE cid=$1 AND product_id=$2',[req.ck,p.id]);
 const have=cRows[0]?.qty||0,qty=Math.min(p.stock,have+Math.max(1,int(req.body.qty,1)));
 await db.query('INSERT INTO carts VALUES($1,$2,$3) ON CONFLICT(cid,product_id) DO UPDATE SET qty=EXCLUDED.qty',[req.ck,p.id,qty]);
 return respond(200,qty<have+int(req.body.qty,1)?'Added. Limited stock available.':'Added to cart',Number(req.cartCount||0)+qty-have)
}catch(e){next(e)}});
app.post('/cart/update',async(req,res,next)=>{try{
 const{rows}=await db.query('SELECT stock FROM products WHERE id=$1',[int(req.body.id)]);
 const p=rows[0],q=int(req.body.qty);
 if(!p||p.stock<1||q<1)await db.query('DELETE FROM carts WHERE cid=$1 AND product_id=$2',[req.ck,int(req.body.id)]);
 else await db.query('UPDATE carts SET qty=$1 WHERE cid=$2 AND product_id=$3',[Math.min(q,p.stock),req.ck,int(req.body.id)]);
 if(req.get('accept')?.includes('application/json')){
  const items=await cartItems(req.ck),item=items.find(row=>Number(row.id)===int(req.body.id));
  const subtotal=sum(items),deliveryFee=calculateDeliveryFee(items),total=r2(subtotal+deliveryFee);
  return res.json({
   message:'Cart updated',
   cartCount:items.reduce((count,row)=>count+Number(row.qty),0),
   removed:!item,
   qty:item?Number(item.qty):0,
   lineSubtotal:item?M(item.price*item.qty):'',
   subtotal:M(subtotal),
   delivery:deliveryFee?M(deliveryFee):'Free',
   total:M(total)
  })
 }
 res.redirect('/cart?msg=Cart+updated')
}catch(e){next(e)}});
app.post('/cart/remove',async(req,res,next)=>{try{
 await db.query('DELETE FROM carts WHERE cid=$1 AND product_id=$2',[req.ck,int(req.body.id)]);
 res.redirect('/cart?msg=Item+removed')
}catch(e){next(e)}});
app.get('/cart',async(req,res,next)=>{try{
 const it=await cartItems(req.ck);
 const subtotal=sum(it),deliveryFee=calculateDeliveryFee(it),total=r2(subtotal+deliveryFee);
 res.send(page(req,'Cart',`<h1>Your cart</h1>`+(it.length?`<div class="tw"><table><tr><th>Product</th><th>Unit price</th><th>Quantity</th><th>Subtotal</th><th></th></tr>${it.map(i=>`<tr data-cart-row="${i.id}"><td><a href="/product/${i.id}">${esc(i.name)}</a></td><td>${M(i.price)}</td>
<td><form method="post" action="/cart/update" class="row" style="margin:0"><input type="hidden" name="id" value="${i.id}"><input class="cart-quantity" type="number" name="qty" value="${i.qty}" min="1" max="${i.stock}" required aria-label="Quantity for ${esc(i.name)}"></form></td><td><span data-line-subtotal>${M(i.price*i.qty)}</span></td>
<td><form method="post" action="/cart/remove" style="margin:0"><input type="hidden" name="id" value="${i.id}"><button class="del">Remove</button></form></td></tr>`).join('')}</table></div><div class="card" style="margin-top:12px"><div class="row" style="justify-content:space-between;margin:0"><span>Subtotal</span><span data-cart-subtotal>${M(subtotal)}</span></div><div class="row" style="justify-content:space-between;margin:0"><span>Delivery</span><span data-cart-delivery>${deliveryFee?M(deliveryFee):'Free'}</span></div><div class="row price" style="justify-content:space-between;margin:0"><span>Total</span><span data-cart-total>${M(total)}</span></div></div>
<div class="row"><a class="btn ghost" href="/">Continue shopping</a><a class="btn acc" href="/checkout">Proceed to Checkout</a></div>`:`<p>Your cart is empty. <a href="/">Browse products</a>.</p>`)))
}catch(e){next(e)}});

function checkoutPage(req,it,v={},errs=[]){const subtotal=sum(it),deliveryFee=calculateDeliveryFee(it),tot=r2(subtotal+deliveryFee);
 return page(req,'Checkout',`<h1>Checkout</h1>${errs.length?`<div class="err" role="alert"><b>Please check:</b><ul>${errs.map(e=>`<li>${esc(e)}</li>`).join('')}</ul></div>`:''}
<form method="post" action="/checkout" class="two"><div><h2>Your details</h2>
<label for="n">Full name</label><input id="n" name="name" required maxlength="100" autocomplete="name" value="${esc(v.name)}">
<label for="p">Phone number</label><input id="p" type="tel" name="phone" required maxlength="20" autocomplete="tel" value="${esc(v.phone)}">
<label for="a">Shipping address</label><textarea id="a" name="address" rows="3" required maxlength="300" autocomplete="street-address">${esc(v.address)}</textarea></div>
<div><h2>Order summary</h2><div class="card">${it.map(i=>`<div class="row" style="justify-content:space-between;margin:0 0 6px"><span>${esc(i.name)} &times; ${i.qty}</span><span>${M(i.price*i.qty)}</span></div>`).join('')}<div class="row" style="justify-content:space-between"><span>Subtotal</span><span>${M(subtotal)}</span></div><div class="row" style="justify-content:space-between"><span>Delivery</span><span>${deliveryFee?M(deliveryFee):'Free'}</span></div><div class="row price" style="justify-content:space-between"><span>Total</span><span>${M(tot)}</span></div></div>
<p class="mut">Pressing the button below saves your order and opens Telegram with your order details pre-filled, so you can send it to us to arrange payment and delivery.</p>
<button class="acc" style="width:100%;margin-top:14px">Order via Telegram</button></div></form>`)}
app.get('/checkout',async(req,res,next)=>{try{
 const it=await cartItems(req.ck);if(!it.length)return res.redirect('/cart?msg=Your+cart+is+empty');
 const v=req.user?{name:req.user.name}:{};
 res.send(checkoutPage(req,it,v,[]))
}catch(e){next(e)}});
function telegramInvoiceText(o,it){
 const deliveryFee=Number(o.delivery_fee??o.deliveryFee??calculateDeliveryFee(it));
 return[`លេខអ្នកផ្ញើរ: ${SHOP_PHONE}`,`លេខអ្នកទទួល: ${o.phone}`,`ឈ្មោះអ្នកទទួល: ${o.customer_name}`,`ទីតាំង: ${o.address}`,'','Items:',
  ...it.map(i=>`- ${i.name}: ${i.qty} * ${M(i.price)} = ${M(i.price*i.qty)}`),'',`Subtotal: ${M(sum(it))}`,`Delivery: ${deliveryFee?M(deliveryFee):'Free'}`,`តម្លៃសរុប: ${M(o.total)}`].join('\n')}
app.post('/checkout',async(req,res,next)=>{try{
 const it=await cartItems(req.ck);if(!it.length)return res.redirect('/cart?msg=Your+cart+is+empty');
 const b=req.body,v={name:String(b.name||'').trim(),phone:String(b.phone||'').trim(),address:String(b.address||'').trim()},errs=[];
 if(v.name.length<2||v.name.length>100)errs.push('Enter your full name');
 if(!/^\+?[0-9 ()-]{6,20}$/.test(v.phone))errs.push('Enter a valid phone number');if(v.address.length<5||v.address.length>300)errs.push('Enter your shipping address');
 if(errs.length)return res.status(400).send(checkoutPage(req,it,v,errs));
 const client=await db.connect();
 try{
  await client.query('BEGIN');
  const{rows:cur}=await client.query("SELECT p.id,p.name,p.price,p.stock,p.purchase_price,p.image_url,p.free_delivery_count,c.qty FROM carts c JOIN products p ON p.id=c.product_id WHERE c.cid=$1 AND c.qty>0 AND p.stock>0 AND p.status='active' ORDER BY p.id",[req.ck]);
  if(!cur.length)throw checkoutFailure('Your cart is empty');
  const t=crypto.randomBytes(16).toString('hex'),deliveryFee=calculateDeliveryFee(cur),total=r2(sum(cur)+deliveryFee),email=req.user?.email||'';
  const{rows:oRows}=await client.query('INSERT INTO orders(token,customer_name,email,phone,address,total,delivery_fee,payment,payment_status,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',[t,v.name,email,v.phone,v.address,total,deliveryFee,'Telegram','Pending',new Date().toISOString()]);
  const id=oRows[0].id;
  for(const i of cur){
   const{rows:stockRows}=await client.query("UPDATE products SET stock=stock-$1 WHERE id=$2 AND stock >= $1 AND status='active' RETURNING id",[i.qty,i.id]);
   if(!stockRows.length)throw checkoutFailure(`${i.name}: not enough stock available`);
   await client.query('INSERT INTO order_items(order_id,product_id,name,price,qty,purchase_price) VALUES($1,$2,$3,$4,$5,$6)',[id,i.id,i.name,i.price,i.qty,i.purchase_price]);
  }
  await client.query('DELETE FROM carts WHERE cid=$1',[req.ck]);
  await client.query('COMMIT');
  const tgLink='https://t.me/NoyPiseth?text='+encodeURIComponent(telegramInvoiceText({id,customer_name:v.name,phone:v.phone,address:v.address,total,delivery_fee:deliveryFee},cur));
  res.redirect(tgLink);
 }catch(e){
  try{await client.query('ROLLBACK')}catch(rollbackError){return next(rollbackError)}
  if(!e.checkoutFailure)return next(e);
  try{return res.status(400).send(checkoutPage(req,await cartItems(req.ck),v,[e.message]))}
  catch(renderError){return next(renderError)}
 }finally{client.release()}
}catch(e){next(e)}});
app.get('/order/confirmation/:token',async(req,res,next)=>{try{
 const{rows:oRows}=await db.query('SELECT * FROM orders WHERE token=$1',[String(req.params.token)]);
 const o=oRows[0];if(!o)return notFound(req,res);
 const{rows:it}=await db.query('SELECT * FROM order_items WHERE order_id=$1',[o.id]);
 const tgLink='https://t.me/NoyPiseth?text='+encodeURIComponent(telegramInvoiceText(o,it));
 res.send(page(req,'Order confirmed',`<div class="success"><h1 style="margin:0">Thank you! Your order was placed successfully.</h1><p style="margin:6px 0 0">Press the button below to send your order details to us on Telegram so we can confirm payment and delivery.</p></div>
<div class="two" style="margin-top:20px"><div class="card"><h2 style="margin-top:0">Order #${o.id}</h2><p><b>Name:</b> ${esc(o.customer_name)}<br><b>Email:</b> ${esc(o.email)}<br><b>Phone:</b> ${esc(o.phone)}<br><b>Shipping address:</b> ${esc(o.address)}<br><b>Date:</b> ${fmt(o.created_at)}<br><b>Status:</b> ${esc(o.payment_status||'Pending')}</p></div>
<div class="card"><h2 style="margin-top:0">Items</h2>${it.map(i=>`<div class="row" style="justify-content:space-between;margin:0 0 6px"><span>${esc(i.name)} &times; ${i.qty}</span><span>${M(i.price*i.qty)}</span></div>`).join('')}<div class="row" style="justify-content:space-between"><span>Subtotal</span><span>${M(sum(it))}</span></div><div class="row" style="justify-content:space-between"><span>Delivery</span><span>${Number(o.delivery_fee||0)?M(o.delivery_fee):'Free'}</span></div><div class="row price" style="justify-content:space-between"><span>Total amount</span><span>${M(o.total)}</span></div></div></div>
<p><a class="btn acc" href="${tgLink}" target="_blank" rel="noopener">Send order on Telegram</a> <a class="btn ghost" href="/">Continue shopping</a></p>`))
}catch(e){next(e)}});

app.get('/my-orders',async(req,res,next)=>{try{if(!req.user)return res.redirect('/login?next=/my-orders');
 const{rows:l}=await db.query('SELECT * FROM orders WHERE email=$1 ORDER BY id DESC',[req.user.email]);
 res.send(page(req,'My orders',`<h1>My orders</h1><div class="tw"><table><tr><th>Order ID</th><th>Total</th><th>Payment</th><th>Order Date</th><th>Action</th></tr>${l.map(o=>`<tr><td>#${o.id}</td><td>${M(o.total)}</td><td>${esc(o.payment_status||'Pending verification')}</td><td>${fmt(o.created_at)}</td><td><a class="btn ghost" href="/my-orders/${o.id}">View Details</a></td></tr>`).join('')||'<tr><td colspan="5">No orders yet. <a href="/">Browse products</a>.</td></tr>'}</table></div>`))
}catch(e){next(e)}});
app.get('/my-orders/:id',async(req,res,next)=>{try{if(!req.user)return res.redirect('/login?next=/my-orders');
 const{rows:oRows}=await db.query('SELECT * FROM orders WHERE id=$1 AND email=$2',[int(req.params.id),req.user.email]);
 const o=oRows[0];if(!o)return notFound(req,res);
 const{rows:it}=await db.query('SELECT * FROM order_items WHERE order_id=$1',[o.id]);
 res.send(page(req,'Order #'+o.id,`<p><a href="/my-orders">&larr; Back to my orders</a></p><h1>Order #${o.id}</h1><div class="two"><div class="card"><h2 style="margin-top:0">Details</h2><p><b>Name:</b> ${esc(o.customer_name)}<br><b>Email:</b> ${esc(o.email)}<br><b>Phone:</b> ${esc(o.phone)}<br><b>Shipping address:</b> ${esc(o.address)}<br><b>Date:</b> ${fmt(o.created_at)}<br><b>Payment:</b> ${esc(o.payment)} (${esc(o.payment_status||'Pending verification')})</p></div>
<div class="card"><h2 style="margin-top:0">Items</h2>${it.map(i=>`<div class="row" style="justify-content:space-between;margin:0 0 6px"><span>${esc(i.name)} &times; ${i.qty}</span><span>${M(i.price*i.qty)}</span></div>`).join('')}<div class="row" style="justify-content:space-between"><span>Subtotal</span><span>${M(sum(it))}</span></div><div class="row" style="justify-content:space-between"><span>Delivery</span><span>${Number(o.delivery_fee||0)?M(o.delivery_fee):'Free'}</span></div><div class="row price" style="justify-content:space-between"><span>Total amount</span><span>${M(o.total)}</span></div></div></div>`))
}catch(e){next(e)}});

/* ---------- LOGIN / REGISTER (shared by customers and admin) ---------- */
const loginTries={};
const authPage=(req,title,body)=>`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} | ${esc(SHOP)}</title><link rel="stylesheet" href="${STYLE_URL}"></head><body>
<header><div class="wrap"><a class="brand" href="/" style="display:inline-flex;align-items:center;gap:10px"><img src="/img/Metro%20Gear.png" alt="${esc(SHOP)}" style="height:40px;width:auto;max-height:40px;object-fit:contain;border-radius:6px;display:inline-block;vertical-align:middle"><span>${esc(SHOP)}</span></a><nav><a href="/">Home</a></nav></div></header><main class="wrap" style="max-width:420px">${flash(req)}${body}</main>${floatingCart(req)}</body></html>`;
const loginForm=(req,err='')=>authPage(req,'Log in',`<h1>Log in</h1>${err?`<p class="err" role="alert">${esc(err)}</p>`:''}
<form method="post" action="/login" class="card"><input type="hidden" name="next" value="${esc(req.query.next||'')}">
<label for="e" style="margin-top:0">Email</label><input id="e" type="email" name="email" required autocomplete="username">
<label for="pw">Password</label><input id="pw" type="password" name="password" required autocomplete="current-password">
<p><button class="acc" style="width:100%">Log in</button></p></form>
<p><a href="/register${req.query.next?'?next='+encodeURIComponent(req.query.next):''}">No account? Register</a></p>`);
const registerForm=(req,err='')=>authPage(req,'Create account',`<h1>Create account</h1>${err?`<p class="err" role="alert">${esc(err)}</p>`:''}
<form method="post" action="/register" class="card"><input type="hidden" name="next" value="${esc(req.query.next||'')}">
<label for="n" style="margin-top:0">Full name</label><input id="n" name="name" required maxlength="100" autocomplete="name">
<label for="e">Email</label><input id="e" type="email" name="email" required autocomplete="username">
<label for="pw">Password</label><input id="pw" type="password" name="password" required minlength="6" autocomplete="new-password">
<p><button class="acc" style="width:100%">Register</button></p></form>
<p><a href="/login${req.query.next?'?next='+encodeURIComponent(req.query.next):''}">Have an account? Log in</a></p>`);
app.get('/login',(req,res)=>res.send(loginForm(req)));
app.post('/login',async(req,res,next)=>{try{const k=req.ip,t=loginTries[k]=(loginTries[k]||[]).filter(x=>Date.now()-x<9e5);if(t.length>=10)return res.status(429).send(loginForm(req,'Too many attempts. Try again in 15 minutes.'));
 const email=String(req.body.email||'').trim().toLowerCase();
 const{rows}=await db.query('SELECT * FROM users WHERE email=$1',[email]);
 const u=rows[0];
 if(!u||!verifyPassword(req.body.password||'',u)){t.push(Date.now());return res.status(401).send(loginForm(req,'Wrong email or password'))}
 await startSession(res,u.email);await mergeGuestCart(req.cid,u.email); const next=safeNextPath(req.body.next);
 res.redirect(u.role=='admin'?'/admin/dashboard':next)
}catch(e){next(e)}});
app.get('/register',(req,res)=>res.send(registerForm(req)));
app.post('/register',async(req,res,next)=>{try{const email=String(req.body.email||'').trim().toLowerCase(),name=String(req.body.name||'').trim(),pw=String(req.body.password||'');
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return res.status(400).send(registerForm(req,'Enter a valid email address'));
 if(!name||name.length>100)return res.status(400).send(registerForm(req,'Enter your full name'));
 if(pw.length<6)return res.status(400).send(registerForm(req,'Use a password with 6 or more characters'));
 const{rows:existing}=await db.query('SELECT 1 FROM users WHERE email=$1',[email]);
 if(existing.length)return res.status(409).send(registerForm(req,'That email already has an account'));
 const salt=crypto.randomBytes(16).toString('hex');
 await db.query('INSERT INTO users(email,name,salt,hash,role) VALUES($1,$2,$3,$4,$5)',[email,name,salt,pwHash(pw,salt),'customer']);
 await startSession(res,email);await mergeGuestCart(req.cid,email);res.redirect(safeNextPath(req.body.next))
}catch(e){if(e.code==='23505')return res.status(409).send(registerForm(req,'That email already has an account'));next(e)}});
app.post('/logout',async(req,res,next)=>{try{const t=cookie(req,'sid');if(t)await db.query('DELETE FROM sessions WHERE token=$1',[t]);setCookie(res,'sid','','SameSite=Lax; Max-Age=0');res.redirect('/')
}catch(e){next(e)}});

/* ---------- ADMIN ---------- */
app.use('/admin',requireAdmin);
app.get('/admin',(req,res)=>res.redirect('/admin/dashboard'));
app.get('/admin/dashboard',async(req,res,next)=>{try{
 const{rows:orders}=await db.query('SELECT id,customer_name,total,payment_status FROM orders ORDER BY id DESC');
 const{rows:low}=await db.query("SELECT id,name,stock FROM products WHERE status='active' AND stock<=5 ORDER BY stock");
 const pending=orders.filter(o=>o.payment_status==='Pending').slice(0,8);
 const{rows:invRows}=await db.query("SELECT COUNT(*)::int total_products,COALESCE(SUM(stock),0)::int total_units,COALESCE(SUM(price*stock),0) stock_value,COALESCE(SUM(purchase_price*stock),0) import_cost FROM products");
 const inv=invRows[0];
 res.send(apage(req,'Dashboard',`<h1>Admin panel</h1>
<div class="grid dashboard-metrics"><div class="card"><div class="mut">Low stock items</div><div class="price ${low.length?'bad':''}">${low.length}</div></div>
<div class="card"><div class="mut">Total Products</div><div class="price">${inv.total_products}</div></div><div class="card"><div class="mut">Total Units</div><div class="price">${inv.total_units}</div></div>
<div class="card"><div class="mut">Total Stock Value</div><div class="price">${M(inv.stock_value)}</div></div><div class="card"><div class="mut">Total Import Cost</div><div class="price">${M(inv.import_cost)}</div></div></div>
<h2>Orders to process</h2>${pending.length?`<div class="tw"><table><tr><th>Order ID</th><th>Customer</th><th>Total</th><th>Payment</th></tr>${pending.map(o=>`<tr><td><a href="/admin/orders/${o.id}">#${o.id}</a></td><td>${esc(o.customer_name)}</td><td>${M(o.total)}</td><td>${esc(o.payment_status||'Pending verification')}</td></tr>`).join('')}</table></div>`:'<p class="mut">Nothing waiting.</p>'}`))
}catch(e){next(e)}});

app.get('/admin/products',async(req,res,next)=>{try{
 const{rows:l}=await db.query('SELECT id,name,category,purchase_price,price,stock,status,image_url FROM products ORDER BY name ASC');
 res.send(apage(req,'Products',`${stockControlsScript}<div class="row" style="justify-content:space-between;margin:0 0 12px"><h1 style="margin:0">Products</h1><a class="btn acc" href="/admin/products/new">+ Add New Product</a></div><div class="tw table-responsive"><table class="admin-products-table"><tr><th>ID</th><th>Name</th><th>Category</th><th>Purchase</th><th>Price</th><th>Margin</th><th>Stock</th><th>Status</th><th>Actions</th></tr>${l.map(p=>{const margin=p.price>0?Math.round((1-p.purchase_price/p.price)*100):0;return`<tr><td>${p.id}</td><td><div class="row" style="margin:0;flex-wrap:nowrap"><img class="thumb" src="${esc(p.image_url||'/img/none.svg')}" alt=""><span>${esc(p.name)}</span></div></td><td><span class="tag">${esc(p.category||'General')}</span></td><td>${M(p.purchase_price)}</td><td>${M(p.price)}</td><td>${margin}%</td><td class="${p.stock<=5?'bad':''}"><div class="stock-control" data-stock-control data-product-id="${p.id}"><button type="button" class="stock-step" data-stock-step="-1" aria-label="Decrease stock for ${esc(p.name)}" ${p.stock<=0?'disabled':''}>-</button><span data-stock-count>${p.stock}</span><button type="button" class="stock-step" data-stock-step="1" aria-label="Increase stock for ${esc(p.name)}">+</button></div><span class="stock-control-message" data-stock-message role="status" aria-live="polite"></span></td><td><span class="tag">${p.status=='active'?'Active':'Inactive'}</span></td>
<td><div class="row" style="margin:0"><a class="btn ghost" href="/admin/products/${p.id}/edit">Edit</a><form method="post" action="/admin/products/${p.id}/delete" style="margin:0" onsubmit="return confirm('Delete ${esc(p.name).replace(/'/g,'')}?')"><button class="del">Delete</button></form></div></td></tr>`}).join('')||'<tr><td colspan="9">No products yet.</td></tr>'}</table></div>`))
}catch(e){next(e)}});
const stockControlsScript=`<script>
document.addEventListener('click',async event=>{
 const button=event.target instanceof Element?event.target.closest('.stock-step'):null;
 const control=button?.closest('[data-stock-control]');
 if(!button||button.disabled||!control)return;
 const count=control.querySelector('[data-stock-count]'),message=control.parentElement.querySelector('[data-stock-message]');
 const buttons=Array.from(control.querySelectorAll('.stock-step'));
 const updateDisabled=()=>buttons.forEach(item=>{item.disabled=item.dataset.stockStep==='-1'&&Number(count.textContent)===0});
 buttons.forEach(item=>{item.disabled=true});
 message.textContent='';
 try{
  const response=await fetch('/admin/products/'+encodeURIComponent(control.dataset.productId)+'/stock',{
   method:'PATCH',
   headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},
   body:new URLSearchParams({delta:button.dataset.stockStep}),
   credentials:'same-origin'
  });
  let result;
  try{result=await response.json()}
  catch(error){throw new Error('The server returned an invalid stock response.')}
  if(!response.ok)throw new Error(result.error||'Could not update stock.');
  count.textContent=String(result.stock);
  control.closest('td').classList.toggle('bad',Number(result.stock)<=5)
 }catch(error){
  message.textContent=error instanceof Error?error.message:'Could not update stock.';
 }finally{updateDisabled()}
});
</script>`;
app.patch('/admin/products/:id/stock',async(req,res,next)=>{try{
 const rawId=String(req.params.id),id=Number(rawId),delta=String(req.body.delta||'');
 if(!/^[1-9]\d*$/.test(rawId)||!Number.isSafeInteger(id)||!['-1','1'].includes(delta))return res.status(400).json({error:'Invalid product ID or stock adjustment.'});
 const{rows}=await db.query('UPDATE products SET stock=GREATEST(stock+$1,0) WHERE id=$2 RETURNING stock',[Number(delta),id]);
 if(!rows.length)return res.status(404).json({error:'Product not found.'});
 res.json({stock:Number(rows[0].stock)})
}catch(e){next(e)}});
const productImageUploadScript=`<script>
let imageUploadsPending=0;
document.addEventListener('submit',event=>{
 if(imageUploadsPending){event.preventDefault();window.alert('Please wait for image compression to finish before saving.')}
});
async function compressImageUnderMax(file){
 const bitmap=await createImageBitmap(file);
 try{
  const canvas=document.createElement('canvas'),context=canvas.getContext('2d');
  if(!context)throw new Error('Image compression is not supported by this browser.');
  let scale=Math.min(1,2048/Math.max(bitmap.width,bitmap.height));
  for(let attempt=0;attempt<12;attempt++,scale*=0.8){
   canvas.width=Math.max(1,Math.round(bitmap.width*scale));
   canvas.height=Math.max(1,Math.round(bitmap.height*scale));
   context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);
   context.drawImage(bitmap,0,0,canvas.width,canvas.height);
   for(let quality=0.9;quality>=0.35;quality-=0.1){
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    if(blob&&blob.size<1048576)return blob
   }
  }
  throw new Error('Could not compress this image below 1MB.')
 }finally{bitmap.close()}
}
async function handleImageUpload(input,targetId,multiple){
 const target=document.getElementById(targetId);
 imageUploadsPending++;
 try{
  for(const file of Array.from(input.files||[])){
   const blob=await compressImageUnderMax(file);
   const response=await fetch('/admin/products/upload-image',{method:'POST',headers:{'Content-Type':blob.type},body:blob});
   const result=await response.json();
   if(!response.ok)throw new Error(result.error||'Unable to upload this image.');
   target.value=multiple?(target.value?target.value+'\\n':'')+result.image_url:result.image_url
  }
 }catch(error){window.alert(error.message||'Unable to process this image.')}
 finally{imageUploadsPending--;input.value=''}
}
</script>`;
const pform=(req,p,action,title,errs=[])=>apage(req,title,`${productImageUploadScript}<h1>${title}</h1>${errs.length?`<div class="err" role="alert"><ul>${errs.map(e=>`<li>${esc(e)}</li>`).join('')}</ul></div>`:''}<form method="post" action="${action}" class="card" style="max-width:640px">
<label for="n" style="margin-top:0">Name</label><input id="n" name="name" required maxlength="120" value="${esc(p.name)}"><label for="d">Description</label><textarea id="d" name="description" rows="5" maxlength="2000">${esc(p.description)}</textarea>
<label for="c">Category</label><input id="c" name="category" maxlength="40" placeholder="e.g. Electronics" value="${esc(p.category||'')}">
<label for="fd">Free delivery tier</label><select id="fd" name="free_delivery_count" style="color:${deliveryTier(p).color}" onchange="this.style.color=this.options[this.selectedIndex].style.color">${deliveryTiers.map((tier,index)=>`<option value="${index}" style="color:${tier.color}" ${Number(p.free_delivery_count)===index?'selected':''}>${tier.label}</option>`).join('')}</select>
<label for="pp">Purchase price ($)</label><input id="pp" type="number" name="purchase_price" step="0.01" min="0" value="${esc(p.purchase_price??0)}" style="width:100%">
<label for="pr">Price ($)</label><input id="pr" type="number" name="price" step="0.01" min="0" required value="${esc(p.price)}" style="width:100%"><label for="s">Stock quantity</label><input id="s" type="number" name="stock" min="0" step="1" required value="${esc(p.stock)}" style="width:100%">
<label for="i">Main image</label><input id="i" name="image_url" placeholder="https://..., Base64 data URL, or /img/laptop.webp" value="${esc(p.image_url)}">
<input type="file" accept="image/*" aria-label="Upload main image" onchange="handleImageUpload(this,'i',false)">
<p class="mut" style="margin:4px 0 0">Uploaded photos are stored as Base64 data in PostgreSQL. Max 1MB per photo.</p>
<label for="ei">Additional images (one per line, optional)</label><textarea id="ei" name="extra_images" rows="4" placeholder="https://..., Base64 data URL, or /img/laptop-2.webp">${esc((p.extra_images||[]).join('\n'))}</textarea>
<input type="file" accept="image/*" multiple aria-label="Upload additional images" onchange="handleImageUpload(this,'ei',true)">
<label for="st">Status</label><select id="st" name="status"><option value="active" ${p.status!='inactive'?'selected':''}>Active (visible in shop)</option><option value="inactive" ${p.status=='inactive'?'selected':''}>Inactive (hidden)</option></select>
<div class="row"><button class="acc">Save</button><a class="btn ghost" href="/admin/products">Cancel</a></div></form>`);
const MAX_IMAGE_BYTES=1024*1024;
const IMAGE_DATA_RE=/^data:image\/(jpeg|png|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/i;
const IMAGE_TYPES={'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp'};
const isImageData=u=>{
 const match=IMAGE_DATA_RE.exec(String(u||''));
 if(!match)return false;
 const data=Buffer.from(match[2],'base64');
 return data.length>0&&data.toString('base64')===match[2]
};
const isHttpImageUrl=u=>{
 if(!/^https?:\/\//i.test(u))return false;
 try{const url=new URL(u);return ['http:','https:'].includes(url.protocol)&&Boolean(url.hostname)}
 catch{return false}
};
const isImageRef=u=>(u.startsWith('/')&&!u.startsWith('//'))||isImageData(u)||isHttpImageUrl(u);
const imageTooBig=u=>{
 const match=IMAGE_DATA_RE.exec(String(u||''));
 return !!match&&Buffer.from(match[2],'base64').length>MAX_IMAGE_BYTES
};
async function saveUploadedImage(data,contentType){
 const extension=IMAGE_TYPES[contentType];
 if(!extension||!Buffer.isBuffer(data)||!data.length)throw Object.assign(new Error('Upload must be a supported image.'),{status:400});
 if(data.length>MAX_IMAGE_BYTES)throw Object.assign(new Error('Image must be no larger than 1MB.'),{status:400});
 return`data:${contentType};base64,${data.toString('base64')}`
}
const imageUploadParser=express.raw({type:Object.keys(IMAGE_TYPES),limit:MAX_IMAGE_BYTES});
app.post('/admin/products/upload-image',(req,res,next)=>imageUploadParser(req,res,error=>{
 if(error){
  if(error.type==='entity.too.large')return res.status(413).json({error:'Image must be no larger than 1MB.'});
  return next(error)
 }
 next()
}),async(req,res,next)=>{try{
 const contentType=String(req.get('content-type')||'').split(';')[0].toLowerCase();
 const imageUrl=await saveUploadedImage(req.body,contentType);
 res.json({image_url:imageUrl})
}catch(e){if(e.status===400)return res.status(400).json({error:e.message});next(e)}});
function readProd(b){const p={name:String(b.name||'').trim(),description:String(b.description||'').trim(),category:String(b.category||'').trim()||'General',free_delivery_count:Number(b.free_delivery_count),price:Number(b.price),purchase_price:Number(b.purchase_price||0),stock:Number(b.stock),image_url:String(b.image_url||'').trim()||null,status:b.status=='inactive'?'inactive':'active',
  extra_images:String(b.extra_images||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean).slice(0,8)},e=[];
 if(!p.name||p.name.length>120)e.push('Name is required (max 120 characters)');if(p.description.length>2000)e.push('Description is too long');if(p.category.length>40)e.push('Category is too long');
 if(![0,1,2].includes(p.free_delivery_count))e.push('Free delivery tier must be 0, 1, or 2');
 if(!(p.price>=0)||p.price>1e6)e.push('Price must be 0 or more');if(!(p.purchase_price>=0)||p.purchase_price>1e6)e.push('Purchase price must be 0 or more');if(!Number.isInteger(p.stock)||p.stock<0)e.push('Stock must be a whole number, 0 or more');
 if(p.image_url&&!isImageRef(p.image_url))e.push('Main image must be a valid HTTP(S) URL, Base64 image, or path starting with /');
 if(p.image_url&&imageTooBig(p.image_url))e.push('Main image must be no larger than 1MB.');
 for(const u of p.extra_images){if(!isImageRef(u))e.push('Each additional image must be a valid HTTP(S) URL, Base64 image, or path starting with /');if(imageTooBig(u))e.push('Each image must be no larger than 1MB.')}
 return{p,e}}
async function saveExtraImages(id,urls){await db.query('DELETE FROM product_images WHERE product_id=$1',[id]);
 for(let i=0;i<urls.length;i++)await db.query('INSERT INTO product_images(product_id,url,sort) VALUES($1,$2,$3)',[id,urls[i],i])}
app.get('/admin/products/new',(req,res)=>res.send(pform(req,{status:'active',stock:0,category:'General',free_delivery_count:0,purchase_price:0},'/admin/products','Add New Product')));
app.post('/admin/products',async(req,res,next)=>{try{
 const{p,e}=readProd(req.body);if(e.length)return res.status(400).send(pform(req,p,'/admin/products','Add New Product',e));
 const{rows}=await db.query('INSERT INTO products(name,description,price,stock,image_url,status,category,purchase_price,free_delivery_count) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',[p.name,p.description,p.price,p.stock,p.image_url,p.status,p.category,p.purchase_price,p.free_delivery_count]);
 await saveExtraImages(rows[0].id,p.extra_images);res.redirect('/admin/products?msg=Product+added')
}catch(e){next(e)}});
app.get('/admin/products/:id/edit',async(req,res,next)=>{try{
 const{rows}=await db.query('SELECT * FROM products WHERE id=$1',[int(req.params.id)]);
 const p=rows[0];if(!p)return notFound(req,res);
 const{rows:imgRows}=await db.query('SELECT url FROM product_images WHERE product_id=$1 ORDER BY sort,id',[p.id]);
 p.extra_images=imgRows.map(r=>r.url);
 res.send(pform(req,p,'/admin/products/'+p.id,'Edit Product #'+p.id))
}catch(e){next(e)}});
app.post('/admin/products/:id/delete',async(req,res,next)=>{try{
 const id=int(req.params.id);
 await db.query('DELETE FROM products WHERE id=$1',[id]);
 await db.query('DELETE FROM carts WHERE product_id=$1',[id]);
 await db.query('DELETE FROM product_images WHERE product_id=$1',[id]);
 res.redirect('/admin/products?msg=Product+deleted')
}catch(e){next(e)}});
app.post('/admin/products/:id',async(req,res,next)=>{try{
 const id=int(req.params.id);
 const{rows:existing}=await db.query('SELECT 1 FROM products WHERE id=$1',[id]);
 if(!existing.length)return notFound(req,res);
 const{p,e}=readProd(req.body);p.id=id;
 if(e.length)return res.status(400).send(pform(req,p,'/admin/products/'+id,'Edit Product #'+id,e));
 await db.query('UPDATE products SET name=$1,description=$2,price=$3,stock=$4,image_url=$5,status=$6,category=$7,purchase_price=$8,free_delivery_count=$9 WHERE id=$10',[p.name,p.description,p.price,p.stock,p.image_url,p.status,p.category,p.purchase_price,p.free_delivery_count,id]);
 await saveExtraImages(id,p.extra_images);res.redirect('/admin/products?msg=Product+saved')
}catch(e){next(e)}});
app.get('/admin/orders',async(req,res,next)=>{try{
 const{rows:l}=await db.query('SELECT * FROM orders ORDER BY id DESC');
 const statusOpts=['Pending','Paid','Completed','Cancelled'];
 res.send(apage(req,'Order history',`<h1>Order history</h1>
<div class="tw table-responsive"><table class="admin-order-history-table"><tr><th>Order ID</th><th>Customer Name</th><th>Phone Number</th><th>Total Amount</th><th>Status</th><th>Order Date</th><th>Action</th></tr>${l.map(o=>{const status=statusOpts.includes(o.payment_status)?o.payment_status:'Pending';return`<tr><td data-label="Order ID">#${o.id}</td><td data-label="Customer Name">${esc(o.customer_name)}</td><td data-label="Phone Number">${esc(o.phone)}</td><td data-label="Total Amount">${M(o.total)}</td><td data-label="Status"><select class="order-status" data-order-id="${o.id}" data-saved-status="${status}" aria-label="Payment status for order ${o.id}" onchange="updateOrderStatus(this)">${statusOpts.map(option=>`<option value="${option}" ${status===option?'selected':''}>${option}</option>`).join('')}</select><span class="order-status-message" data-status-message role="status" aria-live="polite"></span></td><td data-label="Order Date">${fmt(o.created_at)}</td><td data-label="Actions"><div class="row" style="margin:0"><a class="btn ghost" href="/admin/orders/${o.id}">View Order Details</a><a class="btn ghost" href="/admin/orders/${o.id}/invoice" target="_blank">Invoice</a><form method="post" action="/admin/orders/${o.id}/delete" onsubmit="return confirm('Delete order #${o.id}? This cannot be undone.')" style="margin:0"><button class="del">Delete</button></form></div></td></tr>`}).join('')||'<tr><td colspan="7">No orders yet.</td></tr>'}</table></div>${adminToastScript}${orderStatusScript}`))
}catch(e){next(e)}});
app.get('/admin/orders/:id',async(req,res,next)=>{try{
 const{rows:oRows}=await db.query('SELECT * FROM orders WHERE id=$1',[int(req.params.id)]);
 const o=oRows[0];if(!o)return notFound(req,res);
 const{rows:it}=await db.query('SELECT * FROM order_items WHERE order_id=$1',[o.id]);
 const statusOpts=['Pending','Paid','Completed','Cancelled'];
 res.send(apage(req,'Order #'+o.id,`<p><a href="/admin/orders">&larr; Back to order history</a></p><div class="row" style="justify-content:space-between"><h1 style="margin:0">Order #${o.id}</h1><div class="row" style="margin:0"><a class="btn acc" href="/admin/orders/${o.id}/invoice" target="_blank">Print Invoice</a><form method="post" action="/admin/orders/${o.id}/delete" onsubmit="return confirm('Delete order #${o.id}? This cannot be undone.')" style="margin:0"><button class="del">Delete Order</button></form></div></div><div class="two"><div class="card"><h2 style="margin-top:0">Customer</h2><p><b>Name:</b> ${esc(o.customer_name)}<br><b>Email:</b> ${esc(o.email)}<br><b>Phone:</b> ${esc(o.phone)}<br><b>Shipping address:</b> ${esc(o.address)}<br><b>Date:</b> ${fmt(o.created_at)}<br><b>Payment:</b> ${esc(o.payment)} (${esc(o.payment_status||'Pending verification')})</p>
<form method="post" action="/admin/orders/${o.id}/status" class="row"><label for="ps" style="margin:0">Payment status</label><select id="ps" name="payment_status">${statusOpts.map(s=>`<option value="${s}" ${(o.payment_status||'Pending')==s?'selected':''}>${s}</option>`).join('')}</select><button>Update</button></form></div>
<div class="card"><h2 style="margin-top:0">Purchased items</h2><div class="tw"><table><tr><th>Item</th><th>Qty</th><th>Unit</th><th>Subtotal</th></tr>${it.map(i=>`<tr><td>${esc(i.name)}</td><td>${i.qty}</td><td>${M(i.price)}</td><td>${M(i.price*i.qty)}</td></tr>`).join('')}<tr><th colspan="3">Items subtotal</th><th>${M(sum(it))}</th></tr><tr><th colspan="3">Delivery</th><th>${Number(o.delivery_fee||0)?M(o.delivery_fee):'Free'}</th></tr><tr><th colspan="3">Total</th><th>${M(o.total)}</th></tr></table></div></div></div>`))
}catch(e){next(e)}});
const orderPaymentStatuses=['Pending','Paid','Completed','Cancelled'];
async function updateOrderPaymentStatus(id,status){
 const client=await db.connect();
 try{
  await client.query('BEGIN');
  const{rows:oRows}=await client.query('SELECT payment_status FROM orders WHERE id=$1 FOR UPDATE',[id]);
  if(!oRows.length){await client.query('ROLLBACK');return false}
  const previous=oRows[0].payment_status||'Pending';
  if(previous!=='Cancelled'&&status==='Cancelled'){
   await client.query(`UPDATE products p SET stock=p.stock+i.qty FROM
    (SELECT product_id,SUM(qty)::int qty FROM order_items WHERE order_id=$1 GROUP BY product_id) i
    WHERE p.id=i.product_id`,[id])
  }else if(previous==='Cancelled'&&status!=='Cancelled'){
   const{rows:items}=await client.query('SELECT product_id,SUM(qty)::int qty,MIN(name) name FROM order_items WHERE order_id=$1 GROUP BY product_id',[id]);
   for(const item of items){
    const{rows:stockRows}=await client.query('UPDATE products SET stock=stock-$1 WHERE id=$2 AND stock >= $1 RETURNING id',[item.qty,item.product_id]);
    if(!stockRows.length)throw Object.assign(new Error(`${item.name}: not enough stock to reopen this order`),{status:409})
   }
  }
  await client.query('UPDATE orders SET payment_status=$1 WHERE id=$2',[status,id]);
  await client.query('COMMIT');
  return true
 }catch(e){
  try{await client.query('ROLLBACK')}catch(rollbackError){throw rollbackError}
  throw e
 }finally{client.release()}
}
app.post('/admin/orders/:id/status',async(req,res,next)=>{try{
 const id=int(req.params.id),status=req.body.payment_status;
 if(!orderPaymentStatuses.includes(status))return res.status(400).send('Invalid payment status');
 if(!await updateOrderPaymentStatus(id,status))return notFound(req,res);
 res.redirect('/admin/orders/'+id+'?msg='+encodeURIComponent('Status updated'))
}catch(e){
 if(e.status===409)return res.status(409).send(esc(e.message));
 next(e)
}});
app.patch('/api/orders/:id/status',requireAdminApi,async(req,res,next)=>{try{
 const rawId=String(req.params.id),id=Number(rawId),status=req.body?.status;
 if(!/^[1-9]\d*$/.test(rawId)||!Number.isSafeInteger(id))return res.status(400).json({error:'Invalid order ID.'});
 if(!orderPaymentStatuses.includes(status))return res.status(400).json({error:'Invalid payment status.'});
 if(!await updateOrderPaymentStatus(id,status))return res.status(404).json({error:'Order not found.'});
 res.json({id,status})
}catch(e){
 if(e.status===409)return res.status(409).json({error:e.message});
 next(e)
}});
app.post('/admin/orders/:id/delete',async(req,res,next)=>{try{
 const id=int(req.params.id);
 const client=await db.connect();
 try{
  await client.query('BEGIN');
  const{rows:oRows}=await client.query('SELECT payment_status FROM orders WHERE id=$1 FOR UPDATE',[id]);
  if(!oRows.length){await client.query('ROLLBACK');return notFound(req,res)}
  if(oRows[0].payment_status!=='Cancelled'){
   await client.query(`UPDATE products p SET stock=p.stock+i.qty FROM
    (SELECT product_id,SUM(qty)::int qty FROM order_items WHERE order_id=$1 GROUP BY product_id) i
    WHERE p.id=i.product_id`,[id])
  }
  await client.query('DELETE FROM order_items WHERE order_id=$1',[id]);
  await client.query('DELETE FROM orders WHERE id=$1',[id]);
  await client.query('COMMIT');
  res.redirect('/admin/orders?msg='+encodeURIComponent('Order deleted'))
 }catch(e){
  try{await client.query('ROLLBACK')}catch(rollbackError){return next(rollbackError)}
  next(e)
 }finally{client.release()}
}catch(e){next(e)}});

function invoicePage(o,it){return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Invoice #${o.id} | ${esc(SHOP)}</title><link rel="stylesheet" href="/style.css"></head><body>
<div class="wrap" style="max-width:720px;padding-top:24px">
<div class="row no-print" style="justify-content:flex-end"><button onclick="window.print()">Print</button><a class="btn ghost" href="/admin/orders/${o.id}">Back</a></div>
<div class="card">
<div class="row" style="justify-content:space-between;align-items:flex-start">
<div><h1 style="margin:0">${esc(SHOP)}</h1><p class="mut" style="margin:4px 0">${esc(process.env.MERCHANT_CITY||'Phnom Penh')}</p></div>
<div style="text-align:right"><h2 style="margin:0">INVOICE</h2><p class="mut" style="margin:4px 0">#${o.id}<br>${fmt(o.created_at)}</p></div>
</div>
<hr style="border:none;border-top:1px solid var(--line);margin:18px 0">
<div class="two">
<div><h3 style="margin-top:0">Bill to</h3><p style="margin:0">${esc(o.customer_name)}<br>${esc(o.email)}<br>${esc(o.phone)}<br>${esc(o.address)}</p></div>
<div style="text-align:right"><h3 style="margin-top:0">Payment</h3><p style="margin:0">Method: ${esc(o.payment)}<br>Status: ${esc(o.payment_status||'Pending verification')}</p></div>
</div>
<table style="margin-top:20px"><tr><th>Item</th><th>Qty</th><th>Unit price</th><th>Subtotal</th></tr>${it.map(i=>`<tr><td>${esc(i.name)}</td><td>${i.qty}</td><td>${M(i.price)}</td><td>${M(i.price*i.qty)}</td></tr>`).join('')}<tr><th colspan="3" style="text-align:right">Items subtotal</th><th>${M(sum(it))}</th></tr><tr><th colspan="3" style="text-align:right">Delivery</th><th>${Number(o.delivery_fee||0)?M(o.delivery_fee):'Free'}</th></tr><tr><th colspan="3" style="text-align:right">Total</th><th>${M(o.total)}</th></tr></table>
<p class="mut" style="margin-top:24px">Thank you for your purchase.</p>
</div></div></body></html>`}
app.get('/admin/orders/:id/invoice',async(req,res,next)=>{try{
 const{rows:oRows}=await db.query('SELECT * FROM orders WHERE id=$1',[int(req.params.id)]);
 const o=oRows[0];if(!o)return notFound(req,res);
 const{rows:it}=await db.query('SELECT * FROM order_items WHERE order_id=$1',[o.id]);
 res.send(invoicePage(o,it))
}catch(e){next(e)}});

const REPORT_BRANDS=['Metro Gear','Vera Case'];
const reportCategoryValues=req=>{
 const value=req.query.categories,values=Array.isArray(value)?value:[value];
 return [...new Set(values.filter(v=>typeof v==='string'&&v.trim()).map(v=>v.trim()))]
};
const reportQueryString=({all=false,from,to,categories=[],brand=''})=>{
 const params=new URLSearchParams();
 if(all)params.set('all','1');
 else if(from&&to){params.set('from',from);params.set('to',to)}
 categories.forEach(category=>params.append('categories',category));
 if(REPORT_BRANDS.includes(brand))params.set('brand',brand);
 return params.toString()
};
const reportsReturnQs=req=>reportQueryString({
 all:req.query.all=='1',
 from:validDate(req.query.from)?req.query.from:'',
 to:validDate(req.query.to)?req.query.to:'',
 categories:reportCategoryValues(req),
 brand:REPORT_BRANDS.includes(req.query.brand)?req.query.brand:''
});
const reportsScript=`<script>
(()=>{
 let requestSequence=0;
 async function renderReport(url,options={}){
  const requestId=++requestSequence,scrollX=window.scrollX,scrollY=window.scrollY,method=options.method||'GET';
  try{
   const headers={Accept:'text/html'};
   if(options.body)headers['Content-Type']='application/x-www-form-urlencoded;charset=UTF-8';
   const response=await fetch(url,{method,headers,body:options.body,credentials:'same-origin'});
   const html=await response.text(),parsed=new DOMParser().parseFromString(html,'text/html'),next=parsed.getElementById('reports-content');
   if(requestId!==requestSequence)return false;
   if(!response.ok||!next){
    const details=(parsed.querySelector('main')?.textContent||parsed.body.textContent||'').trim();
    throw new Error(details.slice(0,240)||'Could not update the Reports page.')
   }
   const current=document.getElementById('reports-content');
   if(!current)throw new Error('Reports content is no longer available.');
   const dropdown=document.querySelector('[data-report-category-dropdown]'),dropdownOpen=Boolean(dropdown?.open),dropdownScroll=dropdown?.querySelector('.reports-category-menu')?.scrollTop||0;
   current.replaceWith(next);
   const nextDropdown=document.querySelector('[data-report-category-dropdown]');
   if(nextDropdown&&dropdownOpen){nextDropdown.open=true;const menu=nextDropdown.querySelector('.reports-category-menu');if(menu)menu.scrollTop=dropdownScroll}
   const finalUrl=response.redirected?response.url:url;
   if(method==='GET'&&!options.popstate)history.pushState(null,'',finalUrl);
   else history.replaceState(null,'',finalUrl);
   requestAnimationFrame(()=>window.scrollTo(scrollX,scrollY));
   if(options.successMessage)window.showAdminToast(options.successMessage);
   return true
  }catch(error){
   if(requestId!==requestSequence)return false;
   if(options.restore)options.restore();
   window.showAdminToast(error instanceof Error?error.message:'Could not update the Reports page.',true);
   return false
  }
 }
 document.addEventListener('submit',event=>{
  const form=event.target;
  if(!(form instanceof HTMLFormElement))return;
  if(form.matches('[data-reports-filter-form]')){
   event.preventDefault();
   const url=new URL(form.action,location.href);
   url.search=new URLSearchParams(new FormData(form)).toString();
   renderReport(url.href);
   return
  }
  const operation=form.dataset.reportMutation;
  if(!operation)return;
  event.preventDefault();
  if(operation==='delete'&&!window.confirm('Delete this entry?'))return;
  const body=new URLSearchParams(new FormData(form));
  renderReport(form.action,{method:'POST',body,successMessage:operation==='add'?'Entry added.':'Entry deleted.'})
 });
 document.addEventListener('click',event=>{
  const dropdown=document.querySelector('[data-report-category-dropdown]');
  if(dropdown&&!dropdown.contains(event.target))dropdown.open=false;
  const link=event.target instanceof Element?event.target.closest('a.reports-filter-link'):null;
  if(!link)return;
  event.preventDefault();
  renderReport(link.href)
 });
 document.addEventListener('change',event=>{
  const select=event.target;
  if(select instanceof HTMLInputElement&&select.matches('[data-report-category]')){
   const form=select.form,all=form?.querySelector('[data-report-all-categories]'),categories=Array.from(form?.querySelectorAll('[data-report-category-option]')||[]);
   if(!form||!all)return;
   if(select.matches('[data-report-all-categories]')){
    categories.forEach(option=>{option.checked=!select.checked})
   }else{
    const checked=categories.filter(option=>option.checked).length;
    if(checked===categories.length&&checked>0){all.checked=true;categories.forEach(option=>{option.checked=false})}
    else all.checked=checked===0
   }
   const checked=categories.filter(option=>option.checked).length,summary=form.querySelector('[data-report-category-summary]');
   if(summary)summary.textContent=all.checked||checked===categories.length?'Categories (All)':'Categories ('+checked+' selected)';
   const url=new URL(form.action,location.href);
   url.search=new URLSearchParams(new FormData(form)).toString();
   renderReport(url.href);
   return
  }
  if(select instanceof HTMLSelectElement&&select.matches('[data-report-brand-filter]')){
   const previous=select.dataset.savedBrand||'',url=new URL(location.href);
   if(select.value)url.searchParams.set('brand',select.value);else url.searchParams.delete('brand');
   renderReport(url.href,{restore:()=>{select.value=previous}})
  }
 });
 document.addEventListener('input',event=>{
  if(event.target instanceof HTMLInputElement&&event.target.type==='date'){
   const all=event.target.form?.querySelector('input[name="all"]');
   if(all)all.remove()
  }
 });
 window.addEventListener('popstate',()=>renderReport(location.href,{popstate:true}))
})();
</script>`;
app.post('/admin/reports/other',async(req,res,next)=>{try{
 const description=String(req.body.description||'').trim(),brand=String(req.body.brand||'Metro Gear'),amountValue=String(req.body.amount??'').trim(),amount=amountValue===''?NaN:Number(amountValue),entryDate=String(req.body.entry_date||'').trim();
 if(!description||description.length>120||!['Metro Gear','Vera Case'].includes(brand)||!Number.isFinite(amount)||Math.abs(amount)>=100000000||entryDate&&!validDate(entryDate))return res.status(400).send('Invalid brand, description, amount, or date');
 await db.query('INSERT INTO report_other_entries(brand,description,amount,entry_date) VALUES($1,$2,$3,$4)',[brand,description,amount,entryDate||new Date().toISOString().slice(0,10)]);
 const qs=reportsReturnQs(req);
 res.redirect('/admin/reports'+(qs?'?'+qs:''))
}catch(e){next(e)}});
app.post('/admin/reports/other/:id/delete',async(req,res,next)=>{try{
 await db.query('DELETE FROM report_other_entries WHERE id=$1',[int(req.params.id)]);
 const qs=reportsReturnQs(req);
 res.redirect('/admin/reports'+(qs?'?'+qs:''))
}catch(e){next(e)}});

function parseOrderItems(value){
 if(typeof value==='string'){
  try{value=JSON.parse(value)}
  catch(e){if(e instanceof SyntaxError)return[];throw e}
 }
 if(value==null)return[];
 const items=Array.isArray(value)?value:[value];
 return items.map(item=>{
  if(typeof item==='string'){
   try{return JSON.parse(item)}
   catch(e){if(e instanceof SyntaxError)return null;throw e}
  }
  return item
 }).filter(item=>item&&typeof item==='object'&&!Array.isArray(item))
}
async function reportProductSales(rangeDateCondO,rangeParams,includePending=false,selectedCategories=[]){
 const orderStatuses=includePending?"('Paid','Completed','Pending')":"('Paid','Completed')";
 const{rows:orders}=await db.query(`SELECT o.id,o.payment_status,to_jsonb(o)->'items' items
 FROM orders o WHERE o.payment_status IN ${orderStatuses} ${rangeDateCondO}`,rangeParams);
 const orderIds=orders.map(o=>o.id);
 const{rows:normalizedItems}=orderIds.length?await db.query(`SELECT oi.order_id,oi.product_id,oi.name,oi.qty,oi.price,oi.purchase_price,p.purchase_price current_purchase_price,p.image_url,p.category,
 ($2::text[] IS NULL OR p.category=ANY($2::text[])) category_match
 FROM order_items oi LEFT JOIN products p ON p.id=oi.product_id
 WHERE oi.order_id=ANY($1::int[])`,[orderIds,selectedCategories.length?selectedCategories:null]):{rows:[]};
 const normalizedByOrder=new Map();
 for(const item of normalizedItems){
  if(!normalizedByOrder.has(item.order_id))normalizedByOrder.set(item.order_id,[]);
  normalizedByOrder.get(item.order_id).push(item)
 }
 const sales=new Map();
 const orderIdsWithSales=new Set();
 const productCategories=new Map();
 if(selectedCategories.length){
  const{rows:categoryRows}=await db.query('SELECT id,category FROM products');
  for(const product of categoryRows)productCategories.set(String(product.id),product.category)
 }
 const addItem=(item,orderId)=>{
  const name=String(item.name??item.title??'').trim();
  const qty=Number(item.qty??item.quantity),price=Number(item.price);
  const rawCost=item.cost??item.purchase_price??item.current_purchase_price??0,cost=Number(rawCost);
  if(!name||!Number.isFinite(qty)||qty<=0||!Number.isFinite(price)||price<0||!Number.isFinite(cost)||cost<0)return;
  if(selectedCategories.length&&!(item.category_match??selectedCategories.includes(item.category)))return;
  orderIdsWithSales.add(orderId);
  const productId=item.product_id??item.productId;
  const key=productId==null?'name:'+name.toLowerCase():'id:'+productId;
  const sale=sales.get(key)||{name,image_url:item.image_url||'',qty:0,revenue:0,cost:0};
  sale.qty+=qty;
  sale.revenue+=qty*price;
  sale.cost+=qty*cost;
  if(!sale.image_url&&item.image_url)sale.image_url=item.image_url;
  sales.set(key,sale)
 };
 for(const order of orders){
  const normalized=normalizedByOrder.get(order.id);
  if(normalized?.length){
   normalized.forEach(item=>addItem(item,order.id));
   continue
  }
  parseOrderItems(order.items).forEach(item=>{
   const productId=item.product_id??item.productId;
   addItem({...item,category:productCategories.get(String(productId))??item.category},order.id)
  })
 }
 const rows=[...sales.values()].map(sale=>({
  name:sale.name,image_url:sale.image_url,pqty:sale.qty,prev:r2(sale.revenue),pcost:r2(sale.cost),pprofit:r2(sale.revenue-sale.cost)
 })).sort((a,b)=>b.pqty-a.pqty);
 const totals=rows.reduce((a,p)=>({
  qty:a.qty+p.pqty,rev:a.rev+p.prev,cost:a.cost+p.pcost,profit:a.profit+p.pprofit
 }),{qty:0,rev:0,cost:0,profit:0});
 return{rows,totals,orders:orderIdsWithSales.size}
}

app.get('/admin/reports',async(req,res,next)=>{try{
 const TZ=process.env.SHOP_TZ||'Asia/Phnom_Penh';
 const tzDate=d=>new Intl.DateTimeFormat('en-CA',{timeZone:TZ}).format(d);
 const todayStr=tzDate(new Date());
 const todayD=new Date(todayStr+'T00:00:00Z');
 const mondayD=new Date(todayD);mondayD.setUTCDate(todayD.getUTCDate()-((todayD.getUTCDay()+6)%7));
 const weekFrom=mondayD.toISOString().slice(0,10);
 const monthFromDay=todayStr.slice(0,7)+'-01';
 const isAll=req.query.all=='1';
 const from=isAll?'':(validDate(req.query.from)?req.query.from:monthFromDay);
 const to=isAll?'':(validDate(req.query.to)?req.query.to:todayStr);
 if(!isAll&&from>to)return res.status(400).send('Invalid from/to date');
 const{rows:categoryRows}=await db.query("SELECT DISTINCT category FROM products WHERE category IS NOT NULL AND BTRIM(category)<>'' ORDER BY category");
 const availableCategories=categoryRows.map(row=>row.category);
 const requestedCategories=reportCategoryValues(req);
 const selectedCategories=req.query.all_categories==='1'?[]:availableCategories.filter(category=>requestedCategories.includes(category));
 const selectedBrand=REPORT_BRANDS.includes(req.query.brand)?req.query.brand:'';
 const rangeDateCond=isAll?'':`AND (created_at::timestamptz AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date`;
 const rangeDateCondO=isAll?'':`AND (o.created_at::timestamptz AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date`;
 const rangeParams=isAll?[]:[TZ,from,to];
 const{rows:perf,orders:perfOrders}=await reportProductSales(rangeDateCondO,rangeParams,true,selectedCategories);
 const perfTotals=perf.reduce((totals,sale)=>({
  qty:totals.qty+sale.pqty,
  rev:totals.rev+sale.prev,
  cost:totals.cost+sale.pcost,
  profit:totals.profit+sale.pprofit
 }),{qty:0,rev:0,cost:0,profit:0});
 const{rows:rangePendingRows}=await db.query(`SELECT COALESCE(SUM(total),0) total,COUNT(*) n FROM orders WHERE payment_status='Pending' ${rangeDateCond}`,rangeParams);
 const rangeRev=r2(perfTotals.rev),rangeCost=r2(perfTotals.cost),rangeOrders=perfOrders;
 const rangePendingTotal=r2(rangePendingRows[0].total),rangePendingOrders=Number(rangePendingRows[0].n);
 const otherConditions=[],otherParams=[];
 if(!isAll){otherParams.push(from,to);otherConditions.push('entry_date BETWEEN $1::date AND $2::date')}
 if(selectedBrand){otherParams.push(selectedBrand);otherConditions.push(`COALESCE(NULLIF(BTRIM(brand),''),'Metro Gear')=$${otherParams.length}`)}
 const otherWhere=otherConditions.length?'WHERE '+otherConditions.join(' AND '):'';
 const[{rows:otherEntries},{rows:otherTotals}]=await Promise.all([
  db.query(`SELECT id,COALESCE(NULLIF(BTRIM(brand),''),'Metro Gear') AS brand,description,amount,entry_date FROM report_other_entries ${otherWhere} ORDER BY entry_date DESC,id DESC`,otherParams),
  db.query(`SELECT COALESCE(SUM(amount),0) total FROM report_other_entries ${otherWhere}`,otherParams)
 ]);
 const dateOnly=d=>d instanceof Date?d.toISOString().slice(0,10):String(d).slice(0,10);
 const otherTotal=r2(otherTotals[0].total);
 const signedAmount=n=>Number(n)<0?'-'+M(Math.abs(Number(n))):M(n);
 const netProfit=r2(rangeRev-rangeCost+otherTotal);
 const rangeLabel=isAll?'All time':`${esc(from)} to ${esc(to)}`;
 const exportQs=reportQueryString({all:isAll,from,to,categories:selectedCategories,brand:selectedBrand});
 const filterHref=({all=false,from:filterFrom,to:filterTo})=>`?${reportQueryString({all,from:filterFrom,to:filterTo,categories:selectedCategories,brand:selectedBrand})}`;
 const categorySummary=selectedCategories.length===0||selectedCategories.length===availableCategories.length?'Categories (All)':`Categories (${selectedCategories.length} selected)`;
 const categoryOptions=`<label class="reports-category-option"><input type="checkbox" name="all_categories" value="1" data-report-category data-report-all-categories ${selectedCategories.length?'':'checked'}>All Categories</label>${availableCategories.map(category=>`<label class="reports-category-option"><input type="checkbox" name="categories" value="${esc(category)}" data-report-category data-report-category-option ${selectedCategories.includes(category)?'checked':''}>${esc(category)}</label>`).join('')}`;
 const dateFilterBar=`<form method="get" action="/admin/reports" data-reports-filter-form class="reports-filters no-print" style="margin-bottom:16px">
${isAll?'<input type="hidden" name="all" value="1">':''}${selectedBrand?`<input type="hidden" name="brand" value="${esc(selectedBrand)}">`:''}
<div class="reports-toolbar">
<div class="reports-presets">
<a class="btn ghost reports-filter-link" href="${filterHref({from:todayStr,to:todayStr})}">Today</a>
<a class="btn ghost reports-filter-link" href="${filterHref({from:weekFrom,to:todayStr})}">This Week</a>
<a class="btn ghost reports-filter-link" href="${filterHref({from:monthFromDay,to:todayStr})}">This Month</a>
<a class="btn ghost reports-filter-link" href="${filterHref({all:true})}">All Time</a>
 </div><div class="reports-date-range">
<label class="reports-date-field" for="from">From<input id="from" type="date" name="from" value="${esc(from)}" onclick="this.showPicker?.()" ondblclick="this.showPicker?.()"></label>
<label class="reports-date-field" for="to">To<input id="to" type="date" name="to" value="${esc(to)}" onclick="this.showPicker?.()" ondblclick="this.showPicker?.()"></label>
</div>
<details class="reports-category-dropdown" data-report-category-dropdown><summary data-report-category-summary aria-label="Filter product sales by category">${categorySummary}</summary><div class="reports-category-menu" role="group" aria-label="Filter product sales by category">${categoryOptions}</div></details>
<div class="reports-actions">
<button>Apply</button>
<a class="btn ghost" href="/admin/reports/export?${exportQs}">Export Excel</a>
<button type="button" onclick="window.print()">Export PDF</button>
</div>
</div>
</form>`;
 res.send(apage(req,'Reports',`<div id="reports-content"><h1>Reports</h1>
${dateFilterBar}
<h2>${rangeLabel}</h2>
<div class="grid"><div class="card"><div class="mut">Revenue</div><div class="price">${M(rangeRev)}</div></div><div class="card"><div class="mut">Cost</div><div class="price">${M(rangeCost)}</div></div><div class="card"><div class="mut">Other</div><div class="price ${otherTotal<0?'bad':otherTotal>0?'ok':''}">${signedAmount(otherTotal)}</div></div><div class="card"><div class="mut">Profit</div><div class="price">${M(netProfit)}</div></div><div class="card"><div class="mut">Orders</div><div class="price">${rangeOrders}</div></div><div class="card"><div class="mut">Pending (Telegram)</div><div class="price">${rangePendingOrders} / ${M(rangePendingTotal)}</div></div></div>
<h2 style="margin-top:28px">Product Sales Breakdown</h2>
${perf.length?`<div class="tw table-responsive"><table class="report-sales-table"><tr><th>Product Name</th><th>Units Sold</th><th>Revenue</th><th>Cost</th><th>Profit</th></tr>${perf.map(p=>`<tr><td>${p.image_url?`<img src="${esc(p.image_url)}" style="width:36px;height:36px;object-fit:cover;border-radius:6px;vertical-align:middle;margin-right:8px">`:`<span style="display:inline-block;width:36px;height:36px;border-radius:6px;vertical-align:middle;margin-right:8px;background:#eee"></span>`}${esc(p.name)}</td><td>${p.pqty}</td><td>${M(p.prev)}</td><td>${M(p.pcost)}</td><td>${M(p.pprofit)}</td></tr>`).join('')}<tfoot><tr style="font-weight:700"><td>Total</td><td>${perfTotals.qty}</td><td>${M(perfTotals.rev)}</td><td>${M(perfTotals.cost)}</td><td>${M(perfTotals.profit)}</td></tr></tfoot></table></div>`:'<p class="mut">No product sales recorded in this period.</p>'}
<h2 style="margin-top:28px">Other</h2>
<form method="post" action="/admin/reports/other?${exportQs}" data-report-mutation="add" class="row reports-other-form no-print">
<label class="reports-other-field" for="ob">Brand<select id="ob" name="brand" required><option value="" selected disabled>Select a brand</option><option>Metro Gear</option><option>Vera Case</option></select></label>
<label class="reports-other-field reports-other-description" for="od">Description<input id="od" name="description" required maxlength="120" placeholder="e.g., FB Boost, refund"></label>
<label class="reports-other-field" for="oa">Amount<input id="oa" type="number" name="amount" step="0.01" min="-99999999.99" max="99999999.99" required></label>
<label class="reports-other-field" for="oe">Date<input id="oe" type="date" name="entry_date" value="${esc(todayStr)}" onclick="this.showPicker?.()" ondblclick="this.showPicker?.()"></label>
<button>Add Entry</button>
</form>
<div class="row reports-other-brand-filter no-print" style="margin:12px 0"><label for="other-brand-filter" style="margin:0">Filter by Brand</label><select id="other-brand-filter" data-report-brand-filter data-saved-brand="${esc(selectedBrand)}" style="width:auto;min-width:180px"><option value="" ${selectedBrand?'':'selected'}>All Brands</option>${REPORT_BRANDS.map(brand=>`<option value="${esc(brand)}" ${selectedBrand===brand?'selected':''}>${esc(brand)}</option>`).join('')}</select></div>
<div class="tw table-responsive"><table class="report-other-table reports-other-entries"><tr><th>Date</th><th>Brand</th><th>Description</th><th>Amount</th><th></th></tr>${otherEntries.length?otherEntries.map(entry=>`<tr><td>${esc(dateOnly(entry.entry_date))}</td><td>${esc(entry.brand)}</td><td>${esc(entry.description)}</td><td class="${Number(entry.amount)<0?'bad':Number(entry.amount)>0?'ok':''}">${signedAmount(entry.amount)}</td><td><form method="post" action="/admin/reports/other/${entry.id}/delete?${exportQs}" data-report-mutation="delete" class="no-print" style="margin:0"><button class="del">Delete</button></form></td></tr>`).join(''):'<tr><td colspan="5" class="mut">No entries recorded for this period and brand.</td></tr>'}<tfoot><tr style="font-weight:700"><td colspan="3">Net Total</td><td class="${otherTotal<0?'bad':otherTotal>0?'ok':''}">${signedAmount(otherTotal)}</td><td></td></tr></tfoot></table></div></div>${adminToastScript}${reportsScript}`))
}catch(e){next(e)}});

app.get('/admin/reports/export',async(req,res,next)=>{try{
 const isAll=req.query.all=='1';
 const from=isAll?'':(validDate(req.query.from)?req.query.from:'');
 const to=isAll?'':(validDate(req.query.to)?req.query.to:'');
 if(!isAll&&(!from||!to||from>to))return res.status(400).send('Invalid from/to date');
 const{rows:categoryRows}=await db.query("SELECT DISTINCT category FROM products WHERE category IS NOT NULL AND BTRIM(category)<>'' ORDER BY category");
 const availableCategories=categoryRows.map(row=>row.category);
 const requestedCategories=reportCategoryValues(req);
 const selectedCategories=req.query.all_categories==='1'?[]:availableCategories.filter(category=>requestedCategories.includes(category));
 const TZ=process.env.SHOP_TZ||'Asia/Phnom_Penh';
 const rangeDateCondO=isAll?'':`AND (o.created_at::timestamptz AT TIME ZONE $1)::date BETWEEN $2::date AND $3::date`;
 const rangeParams=isAll?[]:[TZ,from,to];
 const{rows:perf,totals:perfTotals}=await reportProductSales(rangeDateCondO,rangeParams,true,selectedCategories);
 const csvCell=v=>{
  let value=v;
  if(typeof value==='string'){
   try{const parsed=JSON.parse(value);if(Array.isArray(parsed))value=parsed}
   catch(e){if(!(e instanceof SyntaxError))throw e}
  }
  if(Array.isArray(value))value=value.map(item=>String(item??'')).join(', ');
  return`"${String(value??'').replace(/"/g,'""')}"`;
 };
 const header=['Product Name','Units Sold','Revenue','Cost','Profit'];
 const lines=[header.join(',')]
  .concat(perf.map(p=>[p.name,p.pqty,p.prev,p.pcost,p.pprofit].map(csvCell).join(',')))
  .concat([['Total',perfTotals.qty,r2(perfTotals.rev),r2(perfTotals.cost),r2(perfTotals.profit)].map(csvCell).join(',')]);
 const fname=`sales-report-${isAll?'all-time':from+'_to_'+to}.csv`;
 res.set({'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="${fname}"`});
 res.send('﻿'+lines.join('\r\n'))
}catch(e){next(e)}});

function notFound(req,res){res.status(404).send(page(req,'Not found','<h1>Page not found</h1><p><a href="/">Back to the shop</a></p>'))}
app.use((req,res)=>notFound(req,res));
app.use((err,req,res,next)=>{if(res.headersSent)return next(err);console.error(err);res.status(500).send(page(req,'Error','<h1>Something went wrong</h1><p><a href="/">Back to the shop</a></p>'))});
async function startServer(){
 try{
  await initDb();
  await seedAdmin()
 }catch(error){
  console.error('Database startup failed; starting the HTTP server without completed database initialization:',error)
 }
 const server=app.listen(PORT,()=>console.log(`${SHOP} running on port ${PORT}`));
 server.on('error',error=>console.error('HTTP server startup failed:',error))
}
startServer().catch(error=>console.error('Server startup failed:',error));
