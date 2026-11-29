// UI validation and percentage-based team ratio suggestions mirror pilot-0.3 server rules.
function validate(total,cats,mice,target){
 if(![total,cats,mice].every(Number.isInteger))return '人数请填写整数';
 if(total<2||total>60)return '总人数请填写2–60人';
 if(cats<1||mice<1)return '猫和鼠至少各1人';
 if(cats+mice!==total)return '猫人数 + 鼠人数必须等于总人数';
 if(target!==undefined){
  if(!Number.isInteger(target)||target<1)return '捕鼠目标请填写至少1人的整数';
  if(target>mice)return '捕鼠目标不能超过鼠队人数（'+mice+'人）';
 }
 return '';
}
function recommend(total){
 if(!Number.isInteger(total)||total<2||total>60)return null;
 if(total===2){
  return {
   total:2,catMin:1,catMax:1,mouseMin:1,mouseMax:1,cats:1,mice:1,target:1,
   catRange:'1人',mouseRange:'1人',ratioLabel:'2人测试局（各半50%）',summary:'参考：猫 1人 · 鼠 1人'
  };
 }
 const catMin=Math.max(1,Math.round(total*0.2));
 const catMax=Math.max(catMin,Math.min(total-1,total===4?2:Math.round(total*0.35)));
 const mouseMin=total-catMax,mouseMax=total-catMin;
 const cats=total<=4?1:Math.max(catMin,Math.min(catMax,Math.round(total*0.28)));
 const mice=total-cats,target=Math.ceil(mice*0.6);
 const fmtRange=(min,max)=>min===max?min+'人':min+'–'+max+'人';
 const catRange=fmtRange(catMin,catMax),mouseRange=fmtRange(mouseMin,mouseMax);
 return {
  total,catMin,catMax,mouseMin,mouseMax,cats,mice,target,
  catRange,mouseRange,ratioLabel:'按猫约20%–35%参考配比',summary:'猫 '+catRange+' · 鼠 '+mouseRange
 };
}
module.exports={validate,recommend};
