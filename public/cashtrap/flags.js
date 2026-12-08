const uk='<path fill="#2e437e" d="M0 0h30v20H0z"/><path stroke="#fff" stroke-width="4.5" d="m0 0 30 20m0-20L0 20"/><path stroke="#d54b59" stroke-width="1.5" d="m0 0 30 20m0-20L0 20"/><path stroke="#fff" stroke-width="6" d="M15 0v20M0 10h30"/><path stroke="#cd4152" stroke-width="3" d="M15 0v20M0 10h30"/>';
const star=(x,y,size,color)=>'<path transform="translate('+x+' '+y+') scale('+size+')" d="m0-3 .8 2.1 2.2.1-1.7 1.4.6 2.3L0 1.6l-1.9 1.3.6-2.3L-3-.8l2.2-.1z" fill="'+color+'"/>';
const stripes=(cs,vertical=false)=>cs.map((c,i)=>'<rect x="'+(vertical?i*30/cs.length:0)+'" y="'+(vertical?0:i*20/cs.length)+'" width="'+(vertical?30/cs.length+.02:30)+'" height="'+(vertical?20:20/cs.length+.02)+'" fill="'+c+'"/>').join('');
const val={
USD:stripes(Array.from({length:13},(_,i)=>i%2?'#fff':'#d45261'))+'<rect width="15" height="11" fill="#344b85"/>'+Array.from({length:16},(_,i)=>'<circle cx="'+(2+(i%4)*3.2)+'" cy="'+(2+Math.floor(i/4)*2.2)+'" r=".6" fill="white"/>').join(''),
GBP:uk,EUR:'<rect width="30" height="20" fill="#304a96"/>'+Array.from({length:12},(_,i)=>star(15+5.7*Math.sin(i*Math.PI/6),10-5.7*Math.cos(i*Math.PI/6),.35,'#f6ce5b')).join(''),
JPY:'<rect width="30" height="20" fill="#f7f5f3"/><circle cx="15" cy="10" r="5.1" fill="#bf324b"/>',
CHF:'<rect width="30" height="20" fill="#d85157"/><path stroke="white" stroke-width="3.5" d="M15 4v12M9 10h12"/>',
CAD:stripes(['#dc535c','#f4f3ec','#dc535c'],true)+'<path fill="#d24952" d="m15 4 1.3 3 1.3-.5-.4 2.2 1.8-1 .2 1.4 1.4-.1-1 1.9.7.7-3.6 2.6.4 1.1-2-.2v2h-.8v-2l-2 .2.4-1.1-3.6-2.6.7-.7-1-1.9 1.4.1.2-1.4 1.8 1-.4-2.2 1.3.5z"/>',
AUD:'<rect width="30" height="20" fill="#2b417e"/><g transform="scale(.51)">'+uk+'</g>'+star(10,14,.84,'#fff')+star(22,5,.57,'#fff')+star(20,11,.62,'#fff')+star(25,10,.5,'#fff')+star(23,16,.62,'#fff'),
NZD:'<rect width="30" height="20" fill="#293e78"/><g transform="scale(.51)">'+uk+'</g>'+[[23,4],[18,9],[25,9],[21,15]].map(([x,y])=>star(x,y,.76,'#fff')+star(x,y,.48,'#d95064')).join(''),
};
const names={EUR:'Euro',USD:'US dollar',GBP:'British pound',JPY:'Japanese yen',AUD:'Australian dollar',CAD:'Canadian dollar',CHF:'Swiss franc',NZD:'New Zealand dollar',CNH:'Offshore yuan'};
const region={SEK:'SE',NOK:'NO',DKK:'DK',PLN:'PL',TRY:'TR',ZAR:'ZA',MXN:'MX',SGD:'SG',HKD:'HK',HUF:'HU',CZK:'CZ',ILS:'IL',CNY:'CN',CNH:'CN',THB:'TH',INR:'IN',BRL:'BR',RUB:'RU',AED:'AE',SAR:'SA',RON:'RO',BGN:'BG',IDR:'ID',ISK:'IS',KRW:'KR',PHP:'PH',MYR:'MY',TWD:'TW',CLP:'CL',COP:'CO'};
export function currencyName(code){try{return names[code]||new Intl.DisplayNames(['en'],{type:'currency'}).of(code)||code;}catch{return code;}}
function flag(code){if(val[code]) return '<span class="flag flag-'+code+'"><svg viewBox="0 0 30 20" preserveAspectRatio="xMidYMid slice" aria-hidden="true">'+val[code]+'</svg></span>';return '<span class="flag genericflag">'+(region[code]?[...region[code]].map(x=>String.fromCodePoint(x.charCodeAt(0)+127397)).join(''):code.slice(0,2))+'</span>';}
export function flags(pair){return '<span class="flagpair" aria-hidden="true">'+pair.split('/').map(flag).join('')+'</span>';}
