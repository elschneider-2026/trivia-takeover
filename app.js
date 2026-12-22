import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { getDatabase, ref, get, set, update, onValue, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js';
import { firebaseConfig } from './firebase-config.js';
import { QUESTIONS } from './questions.js';
const $=id=>document.getElementById(id),show=(id,yes)=>$(id).classList.toggle('hidden',!yes),message=t=>$('message').textContent=t;
let auth,db,uid,code='',host=false,room=null,meta={},current={},players={},deck=[],answers={},answeredRound=-1,localAnswer=null,unsubs=[],timer=null,phaseSeen='',roundSeen=-1,sound=true,audio,transitioning=false,lastClockSecond=null,lastClockRound=-1,serverOffset=0;
function tone(freq=600,dur=.15){if(!sound)return;try{audio ||= new (window.AudioContext||window.webkitAudioContext)();const o=audio.createOscillator(),g=audio.createGain();o.frequency.value=freq;o.type='triangle';g.gain.setValueAtTime(.07,audio.currentTime);g.gain.exponentialRampToValueAtTime(.001,audio.currentTime+dur);o.connect(g);g.connect(audio.destination);o.start();o.stop(audio.currentTime+dur)}catch(e){}}
function clockSound(seconds){if(!sound)return;if(seconds===0){tone(185,.55);return}if(seconds<=5){tone(960,.19);return}tone(seconds%2===0?510:640,.035)}
function fanfare(){[523,659,784,1046].forEach((n,i)=>setTimeout(()=>tone(n,.23),i*160))}

// Champion ceremony: ta-da brass notes, rising whistles, then synthetic applause.
function championSound(){
 if(!sound)return;
 try{
  audio ||= new (window.AudioContext||window.webkitAudioContext)();
  if(audio.state==='suspended')audio.resume();
  const t=audio.currentTime;
  function note(freq,start,duration,type='sawtooth',volume=.055,endFreq=freq){
   const o=audio.createOscillator(),g=audio.createGain();o.type=type;
   o.frequency.setValueAtTime(freq,t+start);
   o.frequency.linearRampToValueAtTime(endFreq,t+start+duration);
   g.gain.setValueAtTime(.0001,t+start);
   g.gain.linearRampToValueAtTime(volume,t+start+.035);
   g.gain.exponentialRampToValueAtTime(.0001,t+start+duration);
   o.connect(g);g.connect(audio.destination);o.start(t+start);o.stop(t+start+duration+.02);
  }
  // Ta-da fanfare.
  [392,494,587].forEach((f,i)=>note(f,i*.22,.28));
  [523,659,784,1047].forEach(f=>note(f,.76,1.05,'triangle',.045));
  // Two rising whistles.
  note(1050,2.0,.65,'sine',.045,1750);
  note(1250,2.75,.7,'sine',.04,2050);
  // Short, overlapping filtered-noise bursts approximate a clapping crowd.
  const buffer=audio.createBuffer(1,Math.floor(audio.sampleRate*.12),audio.sampleRate);
  const samples=buffer.getChannelData(0);
  for(let i=0;i<samples.length;i++)samples[i]=(Math.random()*2-1)*Math.exp(-i/(audio.sampleRate*.026));
  for(let i=0;i<28;i++){
   const start=t+3.55+i*.095+Math.random()*.045;
   const src=audio.createBufferSource(),filter=audio.createBiquadFilter(),gain=audio.createGain();
   src.buffer=buffer;filter.type='bandpass';filter.frequency.value=900+Math.random()*1300;
   filter.Q.value=.65;gain.gain.value=.08+Math.random()*.035;
   src.connect(filter);filter.connect(gain);gain.connect(audio.destination);
   src.start(start);src.stop(start+.12);
  }
 }catch(e){}
}
function theme(){const d=new Date(),m=d.getMonth()+1,day=d.getDate();if(m===12)return '🎄 Christmas Showdown';if(m===10)return '🎃 Halloween Showdown';if(m===2&&day<=15)return '💖 Valentine’s Showdown';if(m===7&&day<=5)return '🎆 Independence Day Showdown';if(m===11&&day>=20&&day<=30)return '🦃 Thanksgiving Showdown';return '✨ Game Show Edition'}
function shuffle(a){let b=[...a];for(let i=b.length-1;i>0;i--){let j=Math.floor(Math.random()*(i+1));[b[i],b[j]]=[b[j],b[i]]}return b}
const CATEGORIES=['Movies','Music','Science','Sports','Technology'];
const HISTORY_KEY='trivia-takeover-used-v2', CUSTOM_KEY='trivia-takeover-custom-v2';
let questionMode='bank',preparedDeck=[],customDraft=[],lastPreviewIds=[],deckUpdating=false;
function readSaved(key,fallback){try{return JSON.parse(localStorage.getItem(key))??fallback}catch(e){return fallback}}
function saveLocal(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true}catch(e){message('Browser storage unavailable. This selection will not persist after closing the tab.');return false}}
function shuffleAnswers(q){const original=q.options.map((text,i)=>({text,correct:i===q.correct}));const mixed=shuffle(original);return {id:q.id||'',category:q.category,text:q.text,options:mixed.map(x=>x.text),correct:mixed.findIndex(x=>x.correct)}}
function makeDeck(){
 const history=readSaved(HISTORY_KEY,{}),chosen=[];
 for(const category of CATEGORIES){
  const pool=QUESTIONS.filter(q=>q.category===category);
  let used=Array.isArray(history[category])?history[category].filter(id=>pool.some(q=>q.id===id)):[];
  let available=pool.filter(q=>!used.includes(q.id));
  // Reset just this category after exhausting its unused questions.
  if(available.length<2){used=[];available=[...pool]}
  // Avoid the same preview if possible, without consuming question history.
  const fresh=available.filter(q=>!lastPreviewIds.includes(q.id));
  const selected=shuffle(fresh.length>=2?fresh:available).slice(0,2);
  chosen.push(...selected);
 }
 lastPreviewIds=chosen.map(q=>q.id);
 return shuffle(chosen.map(shuffleAnswers));
}
function recordHistory(){
 if(questionMode!=='bank')return;
 const history=readSaved(HISTORY_KEY,{});
 for(const category of CATEGORIES){
  const ids=QUESTIONS.filter(q=>q.category===category).map(q=>q.id);
  let used=Array.isArray(history[category])?history[category].filter(id=>ids.includes(id)):[];
  const selected=preparedDeck.filter(q=>q.category===category).map(q=>q.id);
  if(ids.filter(id=>!used.includes(id)).length<selected.length)used=[];
  history[category]=[...new Set([...used,...selected])];
 }
 saveLocal(HISTORY_KEY,history);
}
function emptyCustom(){return {category:'Custom',text:'',options:['','','',''],correct:0}}
function validCustom(q){return q&&typeof q.text==='string'&&q.text.trim().length>0&&q.text.trim().length<=250&&Array.isArray(q.options)&&q.options.length===4&&q.options.every(a=>typeof a==='string'&&a.trim().length>0&&a.trim().length<=120)&&new Set(q.options.map(a=>a.trim().toLowerCase())).size===4&&Number.isInteger(q.correct)&&q.correct>=0&&q.correct<4}
function collectCustom(){const cards=[...$('customQuestions').querySelectorAll('.custom-question')];return cards.map(card=>({category:card.querySelector('.custom-category').value.trim()||'Custom',text:card.querySelector('.custom-text').value.trim(),options:[...card.querySelectorAll('.custom-option')].map(x=>x.value.trim()),correct:Number(card.querySelector('input[type=radio]:checked')?.value??0)}))}
function renderCustomEditor(){
 const root=$('customQuestions');root.replaceChildren();
 customDraft.forEach((q,i)=>{
  const section=document.createElement('fieldset');section.className='custom-question';
  const legend=document.createElement('legend');legend.textContent=`Question ${i+1} of 10`;section.append(legend);
  const cat=document.createElement('input');cat.className='custom-category';cat.maxLength=40;cat.value=q.category||'Custom';cat.setAttribute('aria-label',`Question ${i+1} category`);
  const catLabel=document.createElement('label');catLabel.textContent='Category';catLabel.append(cat);section.append(catLabel);
  const question=document.createElement('textarea');question.className='custom-text';question.rows=2;question.maxLength=250;question.value=q.text||'';question.setAttribute('aria-label',`Question ${i+1} text`);
  const questionLabel=document.createElement('label');questionLabel.textContent='Question';questionLabel.append(question);section.append(questionLabel);
  (q.options||['','','','']).forEach((value,j)=>{
   const line=document.createElement('div');line.className='custom-answer';
   const input=document.createElement('input');input.className='custom-option';input.maxLength=120;input.value=value||'';input.placeholder=`Answer ${'ABCD'[j]}`;input.setAttribute('aria-label',`Question ${i+1} answer ${'ABCD'[j]}`);
   const radio=document.createElement('input');radio.type='radio';radio.name=`correct-${i}`;radio.value=j;radio.checked=q.correct===j;radio.setAttribute('aria-label',`Mark answer ${'ABCD'[j]} correct for question ${i+1}`);
   const label=document.createElement('label');label.textContent='Correct';label.append(radio);
   line.append(input,label);section.append(line);
  });root.append(section);
 });
}
function renderPreview(){
 const root=$('questionPreview');root.replaceChildren();
 preparedDeck.forEach((q,i)=>{
  const item=document.createElement('li');item.textContent=`${q.text} (${q.category}) • Correct: ${'ABCD'[q.correct]}. ${q.options[q.correct]}`;root.append(item);
 });
 $('previewCount').textContent=`${preparedDeck.length} questions ready`;
}
async function publishDeck(next){
 if(!host||meta.phase!=='lobby'||deckUpdating)return false;
 deckUpdating=true;toggleQuestionMode();
 try{await set(ref(db,path('deck')),next);deck=next;preparedDeck=next;renderPreview();message('Question selection updated.');return true}
 catch(e){message('Could not update questions: '+e.message);return false}
 finally{deckUpdating=false;toggleQuestionMode()}
}
async function refreshBank(){if(!host||meta.phase!=='lobby')return;questionMode='bank';$('questionMode').value='bank';toggleQuestionMode();await publishDeck(makeDeck())}
function toggleQuestionMode(){const custom=questionMode==='custom';show('bankSetup',!custom);show('customSetup',custom);show('questionPreview',!custom);show('previewCount',!custom);$('start').disabled=deckUpdating||(custom&&customDraft.length!==10)}
function updateCustomDraft(){customDraft=collectCustom()}
async function useCustom(){
 if(!host||meta.phase!=='lobby')return;
 updateCustomDraft();if(customDraft.length!==10||!customDraft.every(validCustom)){message('Complete all 10 questions. Each needs four different answers and one selected correct answer.');return}
 const selected=customDraft.map((q,i)=>shuffleAnswers({...q,id:`custom-${i+1}`}));
 questionMode='custom';await publishDeck(selected);message('Custom questions ready! You can start the game.');
}
function saveCustom(){updateCustomDraft();if(customDraft.length!==10||!customDraft.every(validCustom)){message('Finish all 10 custom questions before saving.');return}if(saveLocal(CUSTOM_KEY,customDraft))message('Custom game saved in this browser.')}
function loadCustom(){const saved=readSaved(CUSTOM_KEY,null);if(!Array.isArray(saved)||saved.length!==10){message('No saved custom game in this browser.');return}customDraft=saved;questionMode='custom';$('questionMode').value='custom';renderCustomEditor();toggleQuestionMode();message('Saved questions loaded. Select Use These Custom Questions to prepare the game.')}
function setupQuestions(){if(!host)return;show('hostSetup',meta.phase==='lobby');if(meta.phase!=='lobby')return;$('questionMode').value=questionMode;toggleQuestionMode();renderPreview()}
function ranked(){return Object.entries(players).map(([id,p])=>({id,...p})).sort((a,b)=>(b.score||0)-(a.score||0)||a.name.localeCompare(b.name))}
function redrawScores(){const el=$('scores');el.replaceChildren();const list=ranked();if(!list.length){el.textContent='Waiting for players…';return}list.forEach((p,i)=>{const d=document.createElement('div');d.textContent=`${i+1}. ${p.name} • ${p.score||0} pts`;el.append(d)})}
function path(s=''){return `rooms/${code}${s?'/'+s:''}`}
function clearListeners(){unsubs.forEach(f=>f());unsubs=[];clearInterval(timer);timer=null}
function subscribe(){clearListeners();unsubs.push(onValue(ref(db,'.info/serverTimeOffset'),snap=>{serverOffset=snap.val()||0}));unsubs.push(onValue(ref(db,path('meta')),s=>{meta=s.val()||{};render()}));unsubs.push(onValue(ref(db,path('current')),s=>{current=s.val()||{};render()}));unsubs.push(onValue(ref(db,path('players')),s=>{players=s.val()||{};redrawScores();render()}));if(host){unsubs.push(onValue(ref(db,path('deck')),s=>{deck=s.val()||[]}));}}
function enter(c,asHost){code=c;host=asHost;room=ref(db,path());show('entry',false);show('lobby',true);$('roomTitle').textContent=`Room ${code}`;const url=new URL(location.href);url.searchParams.set('room',code);$('invite').textContent=url.href;show('copy',host);subscribe();}
function makeCode(){const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';return Array.from(crypto.getRandomValues(new Uint8Array(6)),v=>chars[v%chars.length]).join('')}
async function create(){if(!uid)return message('Still connecting to Firebase. Please try again.');try{let c;do{c=makeCode()}while((await get(ref(db,`rooms/${c}/meta`))).exists());code=c;const chosen=makeDeck();questionMode='bank';preparedDeck=chosen;await set(ref(db,path()),{meta:{hostUid:uid,phase:'lobby',round:-1,theme:theme()},deck:chosen});enter(c,true);setupQuestions();tone(800)}catch(e){message('Unable to create room: '+e.message)}}
async function join(){if(!uid)return message('Still connecting to Firebase.');const c=$('code').value.trim().toUpperCase(),name=$('nickname').value.trim();if(!/^[A-Z0-9]{6}$/.test(c)||!name||name.length>30)return message('Enter a six-character code and a nickname (1–30 characters).');try{const snap=await get(ref(db,`rooms/${c}/meta`));if(!snap.exists())return message('Room not found. Check the code.');if(snap.val().phase!=='lobby')return message('This game has started. Please join the next game.');const all=(await get(ref(db,`rooms/${c}/players`))).val()||{};if(Object.values(all).some(p=>p.name.toLowerCase()===name.toLowerCase()))return message('That nickname is taken. Try another.');if(Object.keys(all).length>=40)return message('Room is full (40 players maximum).');await set(ref(db,`rooms/${c}/players/${uid}`),{name,score:0});enter(c,false);tone(700)}catch(e){message('Unable to join: '+e.message)}}
function showQuestion(){show('questionCard',true);show('celebration',false);show('lobby',false);const r=meta.round,q=current;if(!q.text)return;$('progress').textContent=`QUESTION ${r+1} / 10 • ${q.category}`;$('question').textContent=q.text;const options=$('choices');options.replaceChildren();q.options.forEach((opt,i)=>{const b=document.createElement('button');b.textContent=`${'ABCD'[i]}. ${opt}`;const submitted=answeredRound===r;b.disabled=host||meta.phase!=='question'||submitted;b.classList.toggle('chosen',submitted&&localAnswer===i);if(meta.phase==='reveal'&&current.correct===i)b.classList.add('correct');b.addEventListener('click',()=>submit(i));options.append(b)});show('advance',host&&meta.phase==='reveal');$('answerStatus').textContent=meta.phase==='reveal'?`✅ Correct answer: ${'ABCD'[current.correct]} • ${q.options[current.correct]}`:host?'Players are answering on their own devices.':answeredRound===r?'✅ Answer locked in!':'Select one answer before time runs out.';}
function podium(final){$('podium').replaceChildren();ranked().slice(0,3).forEach((p,i)=>{const d=document.createElement('div');d.className='rank';d.textContent=`${['🥇','🥈','🥉'][i]} ${p.name} • ${p.score||0} pts`;$('podium').append(d)});$('trophy').textContent=final?'🏆':'';$('celebrationTitle').textContent=final?'🏆 GRAND CHAMPIONS!':'🎊 HALFTIME TOP THREE!';$('encourage').textContent=final?'A huge round of applause for everyone!':'Congratulations, leaders! Everyone else, keep trying. A comeback is still possible!';show('skip',host&&!final);show('again',host&&final)}
function render(){if(!code||!meta.phase)return;$('theme').textContent=meta.theme||theme();const phase=meta.phase,round=meta.round;show('lobby',phase==='lobby');show('questionCard',phase==='question'||phase==='reveal');show('celebration',phase==='halftime'||phase==='finished');$('lobbyStatus').textContent=`${Object.keys(players).length} players joined. ${host?'Start when ready!':'Waiting for host…'}`;show('start',host&&phase==='lobby'&&Object.keys(players).length>0);if(phase==='question'||phase==='reveal')showQuestion();if(phase==='halftime'||phase==='finished')podium(phase==='finished');if(host)setupQuestions();if(phase!==phaseSeen||round!==roundSeen){if(phase==='question'){if(round!==roundSeen){answeredRound=-1;localAnswer=null;if(!host)get(ref(db,path(`answers/${round}/${uid}`))).then(s=>{if(s.exists()&&meta.round===round){answeredRound=round;localAnswer=s.val();showQuestion()}}).catch(()=>{});}tone(680)}if(phase==='halftime')fanfare();if(phase==='finished')championSound();phaseSeen=phase;roundSeen=round}clearInterval(timer);timer=setInterval(()=>{const left=Math.max(0,Math.ceil(((current.deadline||0)-(Date.now()+serverOffset))/1000));$('clock').textContent=left;if(phase==='question'){if(lastClockRound!==round){lastClockRound=round;lastClockSecond=null}if(left!==lastClockSecond){if(lastClockSecond!==null&&left===lastClockSecond-1)clockSound(left);lastClockSecond=left}}else{lastClockSecond=null}if(phase==='halftime')$('breakTimer').textContent=`Next round in ${left}s`;else $('breakTimer').textContent='';if(host&&!transitioning){if(phase==='question'&&left===0)reveal();if(phase==='reveal'&&left===0)advance();if(phase==='halftime'&&left===0)beginRound(5)}},300)}
async function submit(choice){if(host||meta.phase!=='question'||answeredRound===meta.round||Date.now()+serverOffset>=current.deadline)return;try{await set(ref(db,path(`answers/${meta.round}/${uid}`)),choice);answeredRound=meta.round;localAnswer=choice;showQuestion();tone(900)}catch(e){message('Answer not saved: '+e.message)}}
async function beginRound(n){if(!host||transitioning)return;transitioning=true;try{const q=deck[n];if(!q)throw Error('Question deck not loaded.');const deadline=Date.now()+serverOffset+35000;await update(ref(db,path()),{'meta/phase':'question','meta/round':n,current:{category:q.category,text:q.text,options:q.options,deadline}});tone(780)}catch(e){message('Could not begin round: '+e.message)}finally{transitioning=false}}
async function start(){
 if(!host||!Object.keys(players).length)return;
 if(deckUpdating)return message('Please wait for the question selection to finish saving.');
 if(questionMode==='custom'){
  // Require explicit application of the edited custom set before starting.
  const draft=collectCustom();
  if(!draft.every(validCustom)||draft.length!==10){message('Complete all 10 custom questions before starting.');return}
  if(!await publishDeck(draft.map((q,i)=>shuffleAnswers({...q,id:`custom-${i+1}`}))))return;
 }else if(!preparedDeck.length){if(!await publishDeck(makeDeck()))return}
 if(!preparedDeck.length)return;
 recordHistory();await beginRound(0);
}
async function reveal(){if(!host||transitioning||meta.phase!=='question')return;transitioning=true;try{const r=meta.round,q=deck[r];await update(ref(db,path()),{'meta/phase':'reveal','current/deadline':Date.now()+serverOffset+5000,'current/correct':q.correct});const snap=await get(ref(db,path(`answers/${r}`))),responses=snap.val()||{};const changes={};for(const [id,p] of Object.entries(players))if(responses[id]===q.correct)changes[`players/${id}/score`]=(p.score||0)+5;if(Object.keys(changes).length)await update(ref(db,path()),changes);fanfare()}catch(e){message('Reveal/scoring error: '+e.message)}finally{transitioning=false}}
async function advance(){if(!host||transitioning||meta.phase!=='reveal')return;transitioning=true;try{const r=meta.round;if(r===9){await update(ref(db,path()),{'meta/phase':'finished','current/deadline':0});}else if(r===4){await update(ref(db,path()),{'meta/phase':'halftime','current/deadline':Date.now()+serverOffset+15000});}else{transitioning=false;await beginRound(r+1);return}}catch(e){message(e.message)}finally{transitioning=false}}
async function skip(){if(host&&meta.phase==='halftime')beginRound(5)}
async function restart(){if(!host)return;try{questionMode='bank';lastPreviewIds=[];const chosen=makeDeck();preparedDeck=chosen;const changes={'meta/phase':'lobby','meta/round':-1,'meta/theme':theme(),current:null,answers:null,deck:chosen};Object.keys(players).forEach(id=>changes[`players/${id}/score`]=0);await update(ref(db,path()),changes);setupQuestions()}catch(e){message('Restart failed: '+e.message)}}
$('questionMode').onchange=e=>{if(!host||meta.phase!=='lobby')return;questionMode=e.target.value;if(questionMode==='custom'){if(!customDraft.length)customDraft=Array.from({length:10},emptyCustom);renderCustomEditor()}else{publishDeck(makeDeck())}toggleQuestionMode()};
$('refreshQuestions').onclick=refreshBank;
$('useCustom').onclick=useCustom;
$('saveCustom').onclick=saveCustom;
$('loadCustom').onclick=loadCustom;
$('host').onclick=create;$('join').onclick=join;$('start').onclick=start;$('advance').onclick=advance;$('skip').onclick=skip;$('again').onclick=restart;$('sound').onclick=()=>{sound=!sound;$('sound').textContent=sound?'🔊 Sound on':'🔇 Sound off';if(sound)tone()};$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('invite').textContent);message('Player link copied!')}catch(e){message('Select and copy the link shown above.')}};
const params=new URLSearchParams(location.search);if(params.has('room')){$('code').value=params.get('room').slice(0,6).toUpperCase();show('host',false)}
if(firebaseConfig.apiKey.includes('PASTE_'))message('Setup required: edit firebase-config.js with your Firebase web app settings.');else try{const app=initializeApp(firebaseConfig);db=getDatabase(app);auth=getAuth(app);onAuthStateChanged(auth,u=>{if(u)uid=u.uid});if(!auth.currentUser)await signInAnonymously(auth)}catch(e){message('Firebase connection failed: '+e.message)}
