import { normalizeAnalyticsAppReferrer, normalizeAnalyticsLinkSource } from './source';
import { injectScriptsIntoHtml } from '../utils/html-injector';
import { redactAnalyticsPath, sanitizeErrorMessage, sanitizeErrorSource, analyticsCollectionPaused, normalizeAnalyticsEventName, normalizeAnalyticsPath, normalizeAnalyticsTarget, normalizeAnalyticsVisitorId } from './privacy';
import {
  normalizeAnalyticsEventProps,
  normalizeAnalyticsReferrerUrl,
  normalizeAnalyticsUtm,
  normalizeProjectAnalyticsConfig,
  type AnalyticsRolloutVariant,
  type ProjectAnalyticsConfig,
} from './telemetry';

export type AnalyticsTrackerOptions = {
  releaseVersion?: number | null;
  rolloutVariant?: AnalyticsRolloutVariant | null;
  config?: Partial<ProjectAnalyticsConfig> | null;
};

export function buildAnalyticsTracker(
  publicPaths: readonly string[] = [],
  sharedDomain: string | null = null,
  options: AnalyticsTrackerOptions = {},
): string {
  const cfg = normalizeProjectAnalyticsConfig(options.config);
  const releaseVersion = typeof options.releaseVersion === 'number' && Number.isSafeInteger(options.releaseVersion) && options.releaseVersion > 0
    ? options.releaseVersion
    : null;
  const rolloutVariant = options.rolloutVariant === 'stable' || options.rolloutVariant === 'candidate' || options.rolloutVariant === 'preview'
    ? options.rolloutVariant
    : '';
  return `(function(){
if(window.__mofuAnalytics)return;window.__mofuAnalytics=true;
var normalize=${normalizeAnalyticsPath.toString()};
var normalizeLinkSource=${normalizeAnalyticsLinkSource.toString()};
var normalizeAppReferrer=${normalizeAnalyticsAppReferrer.toString()};
var normalizeUtm=${normalizeAnalyticsUtm.toString()};
var normalizeReferrerUrl=${normalizeAnalyticsReferrerUrl.toString()};
var normalizeProps=${normalizeAnalyticsEventProps.toString()};
var publicPaths=${JSON.stringify(publicPaths).replace(/</g, '\\u003c')};
var normalizeVisitor=${normalizeAnalyticsVisitorId.toString()};
var normalizeEvent=${normalizeAnalyticsEventName.toString()};
var redactAnalyticsPath=${redactAnalyticsPath.toString()};
var sanitizeErrorMessage=${sanitizeErrorMessage.toString()};
var sanitizeErrorSource=${sanitizeErrorSource.toString()};
var normalizeTarget=${normalizeAnalyticsTarget.toString()};
var collectionPaused=${analyticsCollectionPaused.toString()};
var releaseVersion=${JSON.stringify(releaseVersion)};
var rolloutVariant=${JSON.stringify(rolloutVariant)};
var cfg=${JSON.stringify(cfg)};
var identityKey='mofu:analytics:visitor:v1';
var identityLifetime=90*86400000;
var sharedDomain=${JSON.stringify(sharedDomain).replace(/</g, '\\u003c')};
function sharedVisitor(){
 if(!sharedDomain||location.protocol!=='https:'||!(location.hostname===sharedDomain||location.hostname.endsWith('.'+sharedDomain)))return null;
 var key='mofu_analytics_browser_v1';
 function read(){try{var matches=document.cookie.split(';').map(function(v){return v.trim();}).filter(function(v){return v.indexOf(key+'=')===0;});if(matches.length!==1)return null;var parts=matches[0].slice(key.length+1).split('.'),id=normalizeVisitor(parts[0]),created=Number(parts[1]);return id&&created>0&&created<=Date.now()&&Date.now()<created+identityLifetime?id:null;}catch(e){return null;}}
 var stored=read();if(stored)return stored;
 var id=uuid();if(!id)return null;
 try{document.cookie=key+'='+id+'.'+Date.now()+'; Max-Age=7776000; Domain='+sharedDomain+'; Path=/; SameSite=Lax; Secure';return read();}catch(e){return null;}
}
function visitor(){
 var now=Date.now();
 var source=window.crypto;
 if(!source||(typeof source.randomUUID!=='function'&&typeof source.getRandomValues!=='function'))return null;
 var storedRaw;
 try{storedRaw=window.localStorage.getItem(identityKey);}catch(e){return null;}
 try{
  var stored=JSON.parse(storedRaw);
  var storedId=stored&&normalizeVisitor(stored.id);
  if(storedId&&Number.isSafeInteger(stored.createdAt)&&stored.createdAt>0&&stored.createdAt<=now&&now<stored.createdAt+identityLifetime)return storedId;
 }catch(e){}
 var id=null;
 try{if(typeof source.randomUUID==='function')id=normalizeVisitor(source.randomUUID());}catch(e){}
 if(!id){
  try{
   var bytes=new Uint8Array(16);source.getRandomValues(bytes);bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
   var hex=Array.from(bytes,function(value){return value.toString(16).padStart(2,'0');}).join('');
   id=hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
  }catch(e){return null;}
 }
 try{window.localStorage.setItem(identityKey,JSON.stringify({id:id,createdAt:now}));}catch(e){return null;}
 return id;
}
function collect(payload){
 return fetch('/api/v1/analytics/collect',{method:'POST',credentials:'same-origin',referrerPolicy:'origin',keepalive:true,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
}
var sourceKey='mofu:analytics:source:v1';
var acqKey='mofu:analytics:acq:v1';
var sourceLifetime=30*60*1000;
var sourceState=null;
var acqState=null;
var visitKey='mofu:analytics:session:v1';
var visitState=null;
var privacyPaused=false;
var checkCopiedVisit=true;
function uuid(){
 var crypto=window.crypto;if(!crypto)return null;
 try{if(typeof crypto.randomUUID==='function'){var id=normalizeVisitor(crypto.randomUUID());if(id)return id;}}catch(e){}
 try{var bytes=new Uint8Array(16);crypto.getRandomValues(bytes);bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;var hex=Array.from(bytes,function(value){return value.toString(16).padStart(2,'0');}).join('');return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);}catch(e){return null;}
}
function visit(){
 var now=Date.now(),storage;
 try{storage=window.sessionStorage;}catch(e){}
 if(!storage)return null;
 var copied=false;
 if(checkCopiedVisit){
  checkCopiedVisit=false;
  try{var navigation=window.performance.getEntriesByType('navigation')[0];copied=!!window.opener&&history.length===1&&navigation&&navigation.type==='navigate';}catch(e){}
 }
 if(!visitState&&!privacyPaused&&!copied){try{visitState=JSON.parse(storage.getItem(visitKey));}catch(e){}}
 privacyPaused=false;
 if(!visitState||!normalizeVisitor(visitState.id)||!Number.isSafeInteger(visitState.touched)||visitState.touched<=0||visitState.touched>now||now-visitState.touched>=sourceLifetime||!Number.isSafeInteger(visitState.sequence)||visitState.sequence<0||visitState.sequence>=1000000){
  var id=uuid();if(!id)return null;visitState={id:id,touched:now,sequence:0};
 }
 var eventId=uuid();if(!eventId)return null;
 visitState.touched=now;visitState.sequence++;
 try{storage.setItem(visitKey,JSON.stringify(visitState));}catch(e){}
 return {sessionId:visitState.id,eventId:eventId,sequence:visitState.sequence,timestamp:now};
}
function optedOut(){var paused=false;try{paused=collectionPaused(document.cookie);}catch(e){}var blocked=paused||navigator.doNotTrack==='1'||window.doNotTrack==='1'||navigator.globalPrivacyControl===true;if(blocked){visitState=null;sourceState=null;acqState=null;currentTrackedPath=null;activeStart=null;last=null;privacyPaused=true;}return blocked;}
function originOf(value){
 var app=normalizeAppReferrer(value);if(app)return app;
 try{var url=new URL(value);if(url.protocol==='https:'||url.protocol==='http:')return url.protocol+'//'+url.hostname.toLowerCase().replace(/\\.$/,'');}catch(e){}
 return '';
}
function rememberable(value){
 if(value==='')return true;
 if(normalizeAppReferrer(value)===value)return true;
 try{var host=new URL(value).hostname;return host!=='localhost'&&!host.endsWith('.localhost')&&!host.includes(':')&&!/^[0-9.]+$/.test(host)&&host.includes('.');}catch(e){return false;}
}
function linkSource(){
 try{var params=new URLSearchParams(location.search||'');for(var name of ['utm_source','ref']){var values=params.getAll(name);if(values.length===1){var source=normalizeLinkSource({param:name,value:values[0]});if(source)return source;}}}catch(e){}
 return null;
}
function parseUtmParams(){
 try{
  var params=new URLSearchParams(location.search||'');
  var raw={};
  var single=function(key){var values=params.getAll(key);return values.length===1?values[0]:undefined;};
  var src=single('utm_source');
  // Generic referral parameters are also used for invitation codes. Only keep known channels.
  if(!src)for(var key of ['ref','via','from']){
   var reviewed=normalizeLinkSource({param:key==='ref'?'ref':'utm_source',value:single(key)});
   if(reviewed){src=reviewed.value;break;}
  }
  if(src)raw.source=src;
  var medium=single('utm_medium');if(medium)raw.medium=medium;
  var campaign=single('utm_campaign');if(campaign)raw.campaign=campaign;
  var content=single('utm_content');if(content)raw.content=content;
  var term=single('utm_term');if(term)raw.term=term;
  return normalizeUtm(raw);
 }catch(e){return null;}
}
function validSource(value,now){
 var marker=value&&value.linkSource,normalized=normalizeLinkSource(marker);
 if(marker!==undefined&&(!normalized||marker.param!==normalized.param||marker.value!==normalized.value))return false;
 return value&&Object.keys(value).every(function(key){return ['referrer','touched','linkSource'].includes(key);})&&typeof value.referrer==='string'&&value.referrer===originOf(value.referrer)&&rememberable(value.referrer)&&Number.isSafeInteger(value.touched)&&value.touched>0&&value.touched<=now&&now-value.touched<sourceLifetime;
}
function restoreAcq(stored,source,host){
 // A tab can have only one of the two historic keys after a blocked or partial write.
 if(!stored||stored.touched!==source.touched)return null;
 var acq={touched:source.touched};
 var utm=normalizeUtm(stored.utm);if(utm)acq.utm=utm;
 var url=normalizeReferrerUrl(stored.referrerUrl,host);
 if(url&&originOf(url)===source.referrer)acq.referrerUrl=url;
 return acq;
}
function entrySource(pageView,historyReturn){
 var now=Date.now();
 var current=originOf(location.origin);
 var host='';try{host=new URL(location.origin).hostname;}catch(e){}
 if(!sourceState){
  var incoming=originOf(document.referrer);
  var sameHost=false;try{sameHost=!!incoming&&new URL(incoming).hostname===new URL(current).hostname;}catch(e){}
  var restored=historyReturn;
  try{var navigation=window.performance.getEntriesByType('navigation')[0];restored=restored||navigation&&(navigation.type==='reload'||navigation.type==='back_forward');}catch(e){}
  var stored=null,storedAcq=null;
  if(sameHost||restored){
   try{stored=JSON.parse(window.sessionStorage.getItem(sourceKey));}catch(e){}
   try{storedAcq=JSON.parse(window.sessionStorage.getItem(acqKey));}catch(e){}
  }
  var valid=validSource(stored,now);
  sourceState=valid?stored:{referrer:restored?current:incoming,touched:now};
  acqState=(valid&&restoreAcq(storedAcq,sourceState,host))||{touched:now};
  if(!sameHost&&!restored){
   var marker=linkSource();if(marker)sourceState.linkSource=marker;
   var parsedUtm=parseUtmParams();if(parsedUtm)acqState.utm=parsedUtm;
   var refUrl=normalizeReferrerUrl(document.referrer,host);if(refUrl)acqState.referrerUrl=refUrl;
  }
 }else if(now<sourceState.touched||now-sourceState.touched>=sourceLifetime){
  sourceState={referrer:current,touched:now};
  acqState={touched:now};
 }
 if(!pageView)return sourceState.referrer;
 sourceState.touched=now;
 if(acqState)acqState.touched=now;
 try{
  var save=rememberable(sourceState.referrer);
  if(save)window.sessionStorage.setItem(sourceKey,JSON.stringify(sourceState));
  else window.sessionStorage.removeItem(sourceKey);
  if(save&&acqState&&(acqState.utm||acqState.referrerUrl))window.sessionStorage.setItem(acqKey,JSON.stringify(acqState));
  else window.sessionStorage.removeItem(acqKey);
 }catch(e){}
 return sourceState.referrer;
}
function viewportBucket(){
 try{
  if(typeof window.innerWidth!=='number'||window.innerWidth<=0)return null;
  var w=window.innerWidth;
  return w<640?'xs':w<1024?'sm':w<1440?'md':'lg';
 }catch(e){return null;}
}
function colorScheme(){
 try{
  if(typeof window.matchMedia!=='function')return null;
  if(window.matchMedia('(prefers-color-scheme: dark)').matches)return 'dark';
  if(window.matchMedia('(prefers-color-scheme: light)').matches)return 'light';
 }catch(e){}
 return null;
}
function attachRelease(payload){
 if(releaseVersion)payload.releaseVersion=releaseVersion;
 if(rolloutVariant)payload.rolloutVariant=rolloutVariant;
}
function attachAcquisition(payload){
 attachRelease(payload);
 if(acqState&&acqState.utm)payload.utm=acqState.utm;
}
function attachDisplay(payload){
 var vp=viewportBucket();if(vp)payload.viewportBucket=vp;
 var cs=colorScheme();if(cs)payload.colorScheme=cs;
}
function attachContext(payload){
 attachAcquisition(payload);
 attachDisplay(payload);
 if(acqState&&acqState.referrerUrl)payload.referrerUrl=acqState.referrerUrl;
}
var last=null;
var currentTrackedPath=null;
var activeStart=null;
var activeElapsed=0;
var maxScroll=0;
var vitals={};
var vitalsSent=false;
var errorCounts={};
var totalErrors=0;
function startEngagement(path){
 currentTrackedPath=path;activeElapsed=0;maxScroll=0;
 var visible=typeof document==='undefined'||document.visibilityState!=='hidden';
 activeStart=visible?Date.now():null;
}
function pauseEngagement(){
 if(activeStart!==null){activeElapsed+=Math.max(0,Date.now()-activeStart);activeStart=null;}
}
function resumeEngagement(){
 if(activeStart===null&&currentTrackedPath!==null)activeStart=Date.now();
}
function measureScroll(){
 try{
  var doc=document.documentElement,body=document.body;
  if(!doc)return;
  var scrollTop=(window.scrollY||doc.scrollTop||(body&&body.scrollTop)||0);
  var viewport=window.innerHeight||doc.clientHeight||0;
  var height=Math.max(doc.scrollHeight||0,(body&&body.scrollHeight)||0,viewport);
  if(height<=0)return;
  var pct=Math.min(100,Math.max(0,Math.round(((scrollTop+viewport)/height)*100)));
  if(pct>maxScroll)maxScroll=pct;
 }catch(e){}
}
function readTtfb(){
 try{
  var nav=window.performance&&typeof window.performance.getEntriesByType==='function'&&window.performance.getEntriesByType('navigation')[0];
  if(nav&&typeof nav.responseStart==='number'&&nav.responseStart>=0&&nav.responseStart<=60000)vitals.ttfb=Math.round(nav.responseStart);
 }catch(e){}
}
function flushEngagement(isPageHide){
 if(optedOut()||!currentTrackedPath)return;
 pauseEngagement();
 var duration=Math.min(1800000,Math.round(activeElapsed));
 var hasEng=cfg.collectEngagement&&(duration>=500||maxScroll>0);
 if(isPageHide&&cfg.collectVitals&&!vitalsSent)readTtfb();
 var hasVitals=isPageHide&&cfg.collectVitals&&!vitalsSent&&Object.keys(vitals).length>0;
 if(!hasEng&&!hasVitals)return;
 // Signals bypass the behavior table and must not consume sequence numbers or prolong attribution.
 if(!visitState)return;
 var payload={path:currentTrackedPath,type:'telemetry'};
 attachRelease(payload);attachDisplay(payload);
 if(hasEng){
  payload.engagement={activeDurationMs:duration,maxScrollDepth:maxScroll,bounced:isPageHide&&visitState.sequence===1&&duration<10000};
 }
 if(hasVitals){payload.vitals=vitals;vitalsSent=true;}
 // keepalive permits delivery on navigation while avoiding the full document URL in Referer.
 collect(payload).catch(function(){});
}
function send(path,eventName,target,props,historyReturn){
 if(typeof document!=='undefined'&&document.prerendering)return;
 if(optedOut())return;
 if(privacyPaused){sourceState={referrer:originOf(location.origin),touched:Date.now()};acqState={touched:Date.now()};}
 var referrer=entrySource(!eventName,historyReturn);
 var payload={path:path,referrer:referrer};
 if(sourceState.linkSource)payload.linkSource=sourceState.linkSource;
 var id=visitor();if(id)payload.visitorId=id;
 var event=visit();
 if(event){
  var browserId=sharedVisitor();if(browserId)payload.browserId=browserId;
  if(location.origin.length+location.pathname.length<=2048)payload.pageUrl=location.origin+redactAnalyticsPath(location.pathname);
  Object.assign(payload,event);
  payload.type=eventName?'event':'pageview';
  if(eventName){
   payload.eventName=eventName;
   if(target)payload.target=target;
   var safeProps=normalizeProps(props);if(safeProps)payload.eventProps=safeProps;
  }
  attachContext(payload);
 }
 else if(eventName)return;
 else attachAcquisition(payload);
 collect(payload).then(function(response){
  if(!eventName&&(id||event)&&response.status===400&&!optedOut())return collect({path:path,referrer:referrer});
 }).catch(function(){});
}
function track(historyReturn){
 if(typeof document!=='undefined'&&document.prerendering)return;
 if(optedOut())return;
 var raw=location.pathname;if(raw===last)return;
 if(last!==null)flushEngagement(false);
 currentTrackedPath=null;
 last=raw;
 var path=normalize(raw,publicPaths);if(path===null)return;
 send(path,null,null,null,historyReturn===true);
 if(cfg.collectEngagement)startEngagement(path);
 else if(cfg.collectVitals)currentTrackedPath=path;
}
function custom(name,target,props){if(optedOut())return;var eventName=normalizeEvent(name),path=normalize(location.pathname,publicPaths);if(eventName&&path!==null)send(path,eventName,normalizeTarget(target),props);}
window.mofuAnalytics={track:custom};
function readDataProps(el){
 try{
  if(!el||!el.attributes)return null;
  var props={},count=0;
  for(var i=0;i<el.attributes.length&&count<8;i++){
   var attr=el.attributes[i];
   if(attr.name.indexOf('data-mofu-prop-')===0){
    var key=attr.name.slice(15).replace(/-/g,'_');
    if(key&&attr.value){props[key]=attr.value;count++;}
   }
  }
  return count>0?props:null;
 }catch(e){return null;}
}
if(typeof document.addEventListener==='function'){
 document.addEventListener('click',function(event){
  if(optedOut())return;
  var target=event.target;if(!target||typeof target.closest!=='function')return;
  var tagged=target.closest('[data-mofu-event],[data-umami-event]');
  var link=target.closest('a[href]'),url=null;
  if(link)try{url=new URL(link.getAttribute('href'),location.href||location.origin+location.pathname);if(url.protocol!=='http:'&&url.protocol!=='https:')url=null;}catch(e){}
  if(tagged){custom(tagged.getAttribute('data-mofu-event')||tagged.getAttribute('data-umami-event'),url&&url.href,readDataProps(tagged));return;}
  if(!cfg.collectAutoEvents||!url)return;
  if(link.hasAttribute('download')||/\\.(?:zip|dmg|exe|msi|apk|appimage|deb|rpm|pkg|pdf|tar|gz|tgz|7z|bz2|xz|zst)$/i.test(url.pathname))custom('download',url.href);else if(url.origin!==location.origin)custom('outbound',url.href);
 },true);
 if(cfg.collectAutoEvents){
  document.addEventListener('copy',function(event){
   if(optedOut())return;
   var el=event.target&&typeof event.target.closest==='function'?event.target.closest('[data-mofu-copy],pre,code'):null;
   if(!el)return;
   var label=el.getAttribute&&el.getAttribute('data-mofu-copy');
   custom('copy',null,label?{label:label}:null);
  },true);
 }
 if(cfg.collectEngagement){
  document.addEventListener('visibilitychange',function(){
   if(document.visibilityState==='hidden')pauseEngagement();else resumeEngagement();
  });
 }
}
if(typeof window.addEventListener==='function'){
 if(cfg.collectEngagement){
  var scrollTick=0;
  window.addEventListener('scroll',function(){
   var now=Date.now();if(now-scrollTick<250)return;scrollTick=now;measureScroll();
  },{passive:true});
 }
 if(cfg.collectEngagement||cfg.collectVitals){
  window.addEventListener('pagehide',function(){measureScroll();flushEngagement(true);});
 }
 if(cfg.collectVitals&&typeof PerformanceObserver==='function'){
  try{
   new PerformanceObserver(function(list){var entries=list.getEntries();var lastEntry=entries[entries.length-1];if(lastEntry&&lastEntry.startTime>=0)vitals.lcp=Math.round(lastEntry.startTime);}).observe({type:'largest-contentful-paint',buffered:true});
  }catch(e){}
  try{
   var clsValue=0;
   new PerformanceObserver(function(list){list.getEntries().forEach(function(entry){if(!entry.hadRecentInput&&entry.value>0)clsValue+=entry.value;});if(clsValue>0)vitals.cls=Math.round(clsValue*10000)/10000;}).observe({type:'layout-shift',buffered:true});
  }catch(e){}
  try{
   new PerformanceObserver(function(list){list.getEntries().forEach(function(entry){if(entry.name==='first-contentful-paint'&&entry.startTime>=0)vitals.fcp=Math.round(entry.startTime);});}).observe({type:'paint',buffered:true});
  }catch(e){}
  try{
   var maxInp=0;
   new PerformanceObserver(function(list){list.getEntries().forEach(function(entry){if(entry.interactionId&&entry.duration>maxInp){maxInp=entry.duration;vitals.inp=Math.round(maxInp);}});}).observe({type:'event',buffered:true,durationThreshold:40});
  }catch(e){}
 }
 if(cfg.collectErrors){
  var sendError=function(name,message,source,line,col){
   if(optedOut()||totalErrors>=10||!message)return;
   name=/^[a-z][a-z0-9_.-]{0,63}$/i.test(String(name))?String(name):'Error';
   message=sanitizeErrorMessage(String(message));
   if(!message)return;
   source=sanitizeErrorSource(source);
   var key=String(name).slice(0,40)+'|'+String(message).slice(0,120)+'|'+String(line||0);
   var count=(errorCounts[key]||0)+1;
   if(count>3)return;
   errorCounts[key]=count;totalErrors++;
   var path=normalize(location.pathname,publicPaths);if(path===null)return;
   if(!visitState)return;
   var payload={path:path,type:'error',error:{name:String(name||'Error').slice(0,64),message:String(message).slice(0,240),firstInSession:count===1}};
   if(source)payload.error.source=String(source).slice(0,256);
   if(typeof line==='number'&&line>=0)payload.error.line=line;
   if(typeof col==='number'&&col>=0)payload.error.col=col;
   attachRelease(payload);attachDisplay(payload);
   collect(payload).catch(function(){});
  };
  window.addEventListener('error',function(e){
   if(!e||!e.message)return;
   sendError((e.error&&e.error.name)||'Error',e.message,e.filename,e.lineno,e.colno);
  });
  window.addEventListener('unhandledrejection',function(e){
   var reason=e&&e.reason;
   var name=(reason&&reason.name)||'UnhandledRejection';
   var msg=typeof reason==='string'?reason:(reason&&reason.message)||'Promise rejected';
   sendError(name,msg);
  });
 }
}
['pushState','replaceState'].forEach(function(name){var original=history[name];history[name]=function(){var result=original.apply(this,arguments);track();return result;};});
window.addEventListener('popstate',track);
window.addEventListener('pageshow',function(event){
 if(!event||!event.persisted||optedOut())return;
 // A cached document's in-memory sequence can be behind another page in this tab.
 visitState=null;sourceState=null;acqState=null;last=null;currentTrackedPath=null;
 track(true);
});
if(typeof document!=='undefined'&&document.prerendering&&typeof document.addEventListener==='function')document.addEventListener('prerenderingchange',function(){if(!document.prerendering)track();},{once:true});
else track();
})();`;
}

export function injectAnalyticsTracker(
  html: string,
  publicPaths: readonly string[] = [],
  sharedDomain: string | null = null,
  options: AnalyticsTrackerOptions = {},
): string {
  if (html.includes('id="mofu-analytics"')) return html;
  const cfg = normalizeProjectAnalyticsConfig(options.config);
  if (!cfg.enabled) return html;
  return injectScriptsIntoHtml(html, [{
    content: `<script id="mofu-analytics">${buildAnalyticsTracker(publicPaths, sharedDomain, { ...options, config: cfg })}</script>`,
    position: 'body-end',
  }]);
}
