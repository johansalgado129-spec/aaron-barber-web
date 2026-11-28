import { dateColombia, plusDays, validPhone } from './helpers.js';

// Los datos se leen y escriben exclusivamente mediante la API de GitHub.
// El token de esta arquitectura es visible en el navegador.
const uuid = () => crypto.randomUUID();
const COLS = ['barbers','services','work_days','blocked_hours','bookings','barber_invites','staff'];
const encode = value => {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
};
const decode = value => new TextDecoder().decode(Uint8Array.from(atob(value.replace(/\s/g,'')), c => c.charCodeAt(0)));
const err = message => { throw new Error(message); };
const time = value => new Date(value).getTime();
const overlaps = (a, b, c, d) => a < d && c < b;
const iso = (day, hour) => new Date(`${day}T${hour.slice(0,5)}:00-05:00`).toISOString();
const hex = bytes => Array.from(bytes, v => v.toString(16).padStart(2,'0')).join('');

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), {name:'PBKDF2'}, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name:'PBKDF2',salt:Uint8Array.from(salt.match(/../g), x=>parseInt(x,16)),iterations:150000,hash:'SHA-256'},key,256);
  return hex(new Uint8Array(bits));
}

function availableSlots(store, barberId, serviceId, day) {
  const barber = store.barbers.find(b => b.id === barberId && b.active);
  const service = store.services.find(s => s.id === serviceId && s.active);
  const work = store.work_days.find(w => w.barber_id === barberId && w.work_date === day);
  if (!barber || !service || !work || work.is_day_off || day < dateColombia() || day > plusDays(dateColombia(),60)) return [];
  const start = time(iso(day,work.opens_at));
  const end = time(iso(day,work.closes_at));
  const duration = Number(service.duration_min) * 60000;
  if (!Number.isFinite(duration) || duration <= 0 || end <= start) return [];
  const busy = store.bookings.filter(b => b.barber_id === barberId && b.status === 'confirmed')
    .map(b => [time(b.start_at),time(b.end_at)]);
  const blocks = store.blocked_hours.filter(b => b.barber_id === barberId)
    .map(b => [time(b.start_at),time(b.end_at)]);
  const result = [];
  for (let t = start; t + duration <= end; t += 5 * 60000) {
    if (t <= Date.now() + 15 * 60000) continue;
    if (![...busy,...blocks].some(([a,b]) => overlaps(t,t+duration,a,b))) result.push({start_at:new Date(t).toISOString()});
  }
  return result;
}

function verifyScheduleChange(store, barberId, day, work) {
  const upcoming = store.bookings.filter(b=>b.barber_id===barberId && b.status==='confirmed' && dateColombia(new Date(b.start_at))===day);
  if (upcoming.length && (!work || work.is_day_off || upcoming.some(b=>time(b.start_at)<time(iso(day,work.opens_at)) || time(b.end_at)>time(iso(day,work.closes_at))))) {
    err('Hay citas confirmadas en esa jornada. Cancélalas o reagéndalas desde administración antes de cerrar esos turnos.');
  }
}

function normalizeStore(store) {
  if (!store || !Array.isArray(store.bookings)) err('El archivo de datos no tiene el formato esperado.');
  for (const field of COLS) if (!Array.isArray(store[field])) store[field] = [];
  return store;
}

export function createGithubClient(config, fetcher = fetch) {
  const owner = encodeURIComponent(config.githubOwner.trim());
  const repo = encodeURIComponent(config.githubDataRepo.trim());
  const branch = config.githubBranch || 'main';
  const path = (config.githubDataPath || 'data/store.json').split('/').map(encodeURIComponent).join('/');
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}`;
  const headers = {
    'Accept':'application/vnd.github+json',
    'Authorization':`Bearer ${config.githubToken.trim()}`,
    'X-GitHub-Api-Version':'2022-11-28',
  };
  let activeUser = null;
  let uploads = new Map();
  let storedSession = null;
  try { storedSession = JSON.parse(localStorage.getItem('barberpro_staff') || 'null'); } catch { /* no local session */ }

  async function read() {
    const response = await fetcher(`${url}?ref=${encodeURIComponent(branch)}&ts=${Date.now()}`, {headers, cache:'no-store'});
    if (!response.ok) {
      const detail = await response.json().catch(()=>({}));
      err(response.status === 404 ? 'No se encontró data/store.json. Comprueba el repositorio de datos y sus permisos.'
        : response.status === 401 || response.status === 403 ? 'GitHub rechazó el token o se alcanzó el límite de consultas.'
        : `Error al leer GitHub (${response.status}): ${detail.message || 'sin detalles'}`);
    }
    const blob = await response.json();
    if (!blob.content || !blob.sha) err('GitHub no devolvió el contenido y SHA del archivo.');
    return {store:normalizeStore(JSON.parse(decode(blob.content))),sha:blob.sha};
  }

  async function mutate(label, callback) {
    for (let attempt=0; attempt<7; attempt++) {
      const {store,sha} = await read();
      const result = await callback(store);
      const response = await fetcher(url, {
        method:'PUT',
        headers:{...headers,'Content-Type':'application/json'},
        body:JSON.stringify({message:`BarberPro: ${label}`,branch,sha,content:encode(JSON.stringify(store,null,2)+'\n')}),
      });
      if (response.ok) return result;
      if (response.status === 409) continue;
      const detail = await response.json().catch(()=>({}));
      err(`No se pudieron guardar los datos (${response.status}): ${detail.message || 'Comprueba el permiso Contents: Read and write.'}`);
    }
    err('El horario cambió mientras se procesaba la operación. Actualiza y vuelve a intentarlo.');
  }

  async function currentStaff(store) {
    if (!storedSession?.id) return null;
    const person = store.staff.find(x=>x.id===storedSession.id && x.email===storedSession.email && x.active!==false);
    return person || null;
  }
  async function permit(store, table, operation, filters, values) {
    const person = await currentStaff(store);
    if (!person) err('Inicia sesión para gestionar esta información.');
    if (person.role === 'admin') return person;
    if (person.role !== 'barber') err('Acceso denegado.');
    if (table === 'work_days' || table === 'blocked_hours') {
      if (values && (Array.isArray(values) ? values.some(v=>v.barber_id!==person.id) : values.barber_id!==person.id)) err('Solo puedes gestionar tu horario.');
      if (filters?.some(f=>f.key==='barber_id' && f.value!==person.id)) err('No puedes modificar el horario de otro barbero.');
      return person;
    }
    if (table === 'barbers' && operation === 'update' && filters?.some(f=>f.key==='id'&&f.value===person.id)
        && Object.keys(values).every(k=>['bio','photo_url'].includes(k))) return person;
    err('La edición del catálogo, personal y citas corresponde al propietario.');
  }

  function query(table) {
    const q = {table,operation:'select',filters:[],sort:null,take:null,payload:null,single:false};
    const chain = {
      select(){return chain;},
      eq(key,value){q.filters.push({key,op:'eq',value});return chain;},
      gte(key,value){q.filters.push({key,op:'gte',value});return chain;},
      is(key,value){q.filters.push({key,op:'is',value});return chain;},
      order(key,options={}){q.sort={key,ascending:options.ascending!==false};return chain;},
      limit(n){q.take=n;return chain;},
      maybeSingle(){q.single=true;return chain;},
      insert(value){q.operation='insert';q.payload=value;return chain;},
      update(value){q.operation='update';q.payload=value;return chain;},
      delete(){q.operation='delete';return chain;},
      upsert(value){q.operation='upsert';q.payload=value;return chain;},
      then(resolve,reject){return run().then(resolve,reject);},
    };
    const match = x=>q.filters.every(f => f.op==='eq' ? x[f.key]===f.value : f.op==='is' ? x[f.key]==null : x[f.key]>=f.value);
    async function run() {
      try {
        if (!COLS.includes(table)) err('Tabla no reconocida.');
        if (q.operation==='select') {
          const {store}=await read();
          const person=await currentStaff(store);
          if (['bookings','work_days','blocked_hours','barber_invites','staff'].includes(table) && !person) err('Debes iniciar sesión.');
          if (table==='barber_invites' && person?.role!=='admin') err('Sin permiso.');
          let data=store[table].filter(match);
          if (table==='staff' && person?.role!=='admin') data=data.filter(x=>x.id===person.id);
          if (person?.role==='barber' && ['bookings','work_days','blocked_hours'].includes(table)) data=data.filter(x=>x.barber_id===person.id);
          if (q.sort) data=data.sort((a,b)=>((a[q.sort.key]>b[q.sort.key])?1:(a[q.sort.key]<b[q.sort.key])?-1:0)*(q.sort.ascending?1:-1));
          if (q.take) data=data.slice(0,q.take);
          return {data:q.single ? (data[0] || null) : data,error:null};
        }
        const data=await mutate(`${q.operation} ${table}`,async store=>{
          await permit(store,table,q.operation,q.filters,q.payload);
          const rows=store[table];
          if (q.operation==='insert') {
            const value={id:uuid(),active:true,created_at:new Date().toISOString(),...q.payload};
            if (table==='barber_invites' && (store.staff.some(s=>s.email===value.email)||rows.some(s=>s.email===value.email))) err('Ese correo ya existe o ya está invitado.');
            if (table==='blocked_hours') {
              if (time(value.end_at)<=time(value.start_at)) err('El intervalo no es válido.');
              if (store.bookings.some(b=>b.barber_id===value.barber_id && b.status==='confirmed' && overlaps(time(value.start_at),time(value.end_at),time(b.start_at),time(b.end_at)))) err('No se puede bloquear un intervalo con reservas confirmadas.');
            }
            rows.push(value);return [value];
          }
          if (q.operation==='upsert') {
            if (table!=='work_days') err('No se permite actualizar esta tabla con upsert.');
            const value=q.payload;verifyScheduleChange(store,value.barber_id,value.work_date,value);
            const index=rows.findIndex(x=>x.barber_id===value.barber_id&&x.work_date===value.work_date);
            if(index<0)rows.push({id:uuid(),...value});else rows[index]={...rows[index],...value};
            return null;
          }
          const targets=rows.filter(match);
          if (q.operation==='update') {
            if (table==='barbers' && q.payload.active===false && store.bookings.some(b=>b.barber_id===targets[0]?.id&&b.status==='confirmed'&&time(b.end_at)>Date.now())) err('El barbero tiene citas futuras. Primero debes reorganizarlas.');
            for (const target of targets) Object.assign(target,q.payload,{updated_at:new Date().toISOString()});
          } else if (q.operation==='delete') {
            if (table==='work_days') for (const target of targets) verifyScheduleChange(store,target.barber_id,target.work_date,null);
            store[table]=rows.filter(x=>!match(x));
          }
          return targets;
        });
        return {data,error:null};
      } catch (error) {return {data:null,error:{message:error.message}};}
    }
    return chain;
  }

  async function rpc(name,args={}) {
    try {
      if (name==='available_slots') {
        const {store}=await read();
        return {data:availableSlots(store,args.p_barber_id,args.p_service_id,args.p_day),error:null};
      }
      if (name==='create_public_booking') {
        const result=await mutate('Nueva cita',store=>{
          const {p_barber_id:b,p_service_id:s,p_start_at:start,p_customer_name:customer_name,p_customer_phone:customer_phone}=args;
          const startAt=time(start),day=dateColombia(new Date(start));
          if (!customer_name || customer_name.trim().length<3 || !validPhone(customer_phone)) err('Nombre o teléfono inválido.');
          if (!availableSlots(store,b,s,day).some(x=>time(x.start_at)===startAt)) err('Este horario acaba de ser reservado o ya no está disponible. Elige otro.');
          const barber=store.barbers.find(x=>x.id===b),service=store.services.find(x=>x.id===s);
          const end_at=new Date(startAt+Number(service.duration_min)*60000).toISOString();
          const booking={id:uuid(),barber_id:b,service_id:s,start_at:new Date(startAt).toISOString(),end_at,
            customer_name:customer_name.trim(),customer_phone:customer_phone.trim(),barber_name:barber.display_name,
            service_name:service.name,price_cop:service.price_cop,price_max_cop:service.price_max_cop||null,status:'confirmed',created_at:new Date().toISOString()};
          store.bookings.push(booking);
          return [{booking_id:booking.id,booked_start:booking.start_at,booked_end:booking.end_at,
            selected_barber:booking.barber_name,selected_service:booking.service_name,final_price_cop:booking.price_cop,final_price_max_cop:booking.price_max_cop}];
        });
        return {data:result,error:null};
      }
      const data=await mutate(name, async store=>{
        const person=await currentStaff(store);
        if (person?.role!=='admin') err('Solo el propietario puede modificar las citas.');
        const booking=store.bookings.find(b=>b.id===args.p_booking_id);
        if(!booking)err('No se encontró la cita.');
        if(name==='admin_cancel_booking'){
          if(booking.status!=='confirmed')err('La cita ya no está confirmada.');
          booking.status='cancelled';booking.cancel_reason=String(args.p_reason||'Cancelada por administración');
        } else if(name==='admin_complete_booking'){
          if(booking.status!=='confirmed')err('La cita ya no está confirmada.');
          booking.status='completed';
        } else if(name==='admin_reschedule_booking'){
          if(booking.status!=='confirmed')err('La cita ya no está confirmada.');
          const copy=store.bookings.filter(x=>x.id!==booking.id);
          const candidate={...store,bookings:copy};
          const day=dateColombia(new Date(args.p_new_start));
          if(!availableSlots(candidate,booking.barber_id,booking.service_id,day).some(x=>time(x.start_at)===time(args.p_new_start)))err('El nuevo horario no está abierto o está ocupado.');
          const duration=time(booking.end_at)-time(booking.start_at);
          booking.start_at=new Date(args.p_new_start).toISOString();booking.end_at=new Date(time(args.p_new_start)+duration).toISOString();
        } else err('Operación desconocida.');
        booking.updated_at=new Date().toISOString();return booking;
      });
      return {data,error:null};
    } catch(error){return {data:null,error:{message:error.message}};}
  }

  async function session(){
    if (!storedSession) return {data:{session:null},error:null};
    try {
      const {store}=await read();const person=await currentStaff(store);
      if(!person){storedSession=null;localStorage.removeItem('barberpro_staff');return {data:{session:null},error:null};}
      activeUser={id:person.id,email:person.email};
      return {data:{session:{user:activeUser}},error:null};
    }catch(error){return {data:{session:null},error:{message:error.message}};}
  }
  const auth={
    getSession:session,
    onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}};},
    async signInWithPassword({email,password}){
      try{
        const {store}=await read();const person=store.staff.find(x=>x.email===email.toLowerCase() && x.active!==false);
        if(!person||await passwordHash(password,person.password_salt)!==person.password_hash)err('Credenciales incorrectas.');
        storedSession={id:person.id,email:person.email};localStorage.setItem('barberpro_staff',JSON.stringify(storedSession));
        activeUser={id:person.id,email:person.email};return {data:{session:{user:activeUser}},error:null};
      }catch(error){return {data:null,error:{message:error.message}};}
    },
    async signUp({email,password}){
      try{
        if(password.length<8)err('La contraseña debe tener por lo menos ocho caracteres.');
        const salt=hex(crypto.getRandomValues(new Uint8Array(16)));
        const hash=await passwordHash(password,salt);
        const id=await mutate('Activación de barbero',store=>{
          const invitation=store.barber_invites.find(x=>x.email===email.toLowerCase() && !x.accepted_at);
          if(!invitation||store.staff.some(x=>x.email===email.toLowerCase()))err('Solo se permiten correos autorizados previamente por el propietario.');
          const id=uuid();invitation.accepted_at=new Date().toISOString();
          store.staff.push({id,email:email.toLowerCase(),full_name:invitation.full_name,role:'barber',password_salt:salt,password_hash:hash,active:true,created_at:new Date().toISOString()});
          store.barbers.push({id,display_name:invitation.full_name,specialty:invitation.specialty,bio:'',photo_url:'',active:true,created_at:new Date().toISOString()});
          return id;
        });
        storedSession={id,email:email.toLowerCase()};localStorage.setItem('barberpro_staff',JSON.stringify(storedSession));
        activeUser={id,email:email.toLowerCase()};return {data:{session:{user:activeUser}},error:null};
      }catch(error){return {data:null,error:{message:error.message}};}
    },
    async signOut(){storedSession=null;activeUser=null;localStorage.removeItem('barberpro_staff');return {error:null};},
    async updateUser({password}){
      try{
        if(!storedSession||password.length<8)err('Inicia sesión y usa al menos ocho caracteres.');
        const salt=hex(crypto.getRandomValues(new Uint8Array(16))),hash=await passwordHash(password,salt);
        await mutate('Cambio de contraseña',store=>{
          const person=store.staff.find(x=>x.id===storedSession.id&&x.email===storedSession.email);
          if(!person)err('La cuenta no existe.');person.password_salt=salt;person.password_hash=hash;
        });return {data:{user:activeUser},error:null};
      }catch(error){return {data:null,error:{message:error.message}};}
    },
  };

  async function optimizePhoto(file) {
    const bitmap=await createImageBitmap(file);
    const ratio=Math.min(1,320/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*ratio));canvas.height=Math.max(1,Math.round(bitmap.height*ratio));
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
    return canvas.toDataURL('image/jpeg',0.7);
  }
  const storage={from(){return {
    async upload(path,file){try{uploads.set(path,await optimizePhoto(file));return {data:{path},error:null};}catch(error){return {data:null,error:{message:error.message}};}},
    getPublicUrl(path){return {data:{publicUrl:uploads.get(path)||''}};},
  };}};
  function channel(){
    let callbacks=[],timer=null,lastSha=null,inFlight=false;
    const obj={
      on(_type,_filter,handler){callbacks.push(handler);return obj;},
      subscribe(){read().then(({sha})=>{lastSha=sha;}).catch(e=>console.warn('Agenda:',e.message));timer=setInterval(async()=>{
        if(document.hidden||inFlight)return;
        inFlight=true;try{const {sha}=await read();if(lastSha&&sha!==lastSha)callbacks[0]?.();lastSha=sha;}catch(e){console.warn('Actualización de agenda:',e.message);}finally{inFlight=false;}
      },30000);return obj;},
      stop(){if(timer)clearInterval(timer);},
    };return obj;
  }
  return {from:query,rpc,auth,storage,channel,removeChannel(c){c?.stop();},readStore:read};
}
