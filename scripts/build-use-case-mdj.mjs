import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = path.join(root, 'docs/diagrams/use-cases.mdj');
const project = JSON.parse(await fs.readFile(outputPath, 'utf8'));
const all=[];
function walk(node){if(!node||typeof node!=='object')return;if(node._type)all.push(node);for(const value of Object.values(node))Array.isArray(value)?value.forEach(walk):value&&typeof value==='object'?walk(value):0;}
walk(project);
const byId=new Map(all.map((item)=>[item._id,item]));
const diagram=all.find((item)=>item._type==='UMLUseCaseDiagram');
const model=byId.get(diagram._parent.$ref);
const subjectView=diagram.ownedViews.find((view)=>view._type==='UMLUseCaseSubjectView');
const subject=byId.get(subjectView.model.$ref);
const caseNameMap=new Map([
  ['Переглянути каталог і партії','Переглянути каталог і партії'],
  ['Зареєструвати продаж','Зареєструвати продаж'],
  ['Керувати товарами й рецептами','Керувати товарами й рецептами'],
  ['Прийняти партію','Прийняти партію'],
  ['Перевести партію до DISPLAY','Перевести партію до DISPLAY'],
  ['Переглянути FEFO-рекомендацію','Переглянути FEFO-рекомендацію'],
  ['Переглянути звіт про списання','Переглянути звіт про списання'],
]);
const actors=all.filter((item)=>item._type==='UMLActor');
const cases=all.filter((item)=>item._type==='UMLUseCase'&&caseNameMap.has(item.name));
if(actors.length!==3||cases.length!==7)throw new Error('Expected three actors and seven business use cases before rebuild.');
const actorViews=new Map(diagram.ownedViews.filter((view)=>view._type==='UMLActorView').map((view)=>[view.model.$ref,view]));
const caseViews=new Map(diagram.ownedViews.filter((view)=>view._type==='UMLUseCaseView').map((view)=>[view.model.$ref,view]));
const oldAssociationView=diagram.ownedViews.find((view)=>view._type==='UMLAssociationView');
const oldIncludeView=diagram.ownedViews.find((view)=>view._type==='UMLIncludeView');
const associationTemplate=byId.get(oldAssociationView?.model?.$ref);
const includeTemplate=byId.get(oldIncludeView?.model?.$ref);
if(!associationTemplate||!includeTemplate)throw new Error('Relationship templates are missing from the existing project.');
const associationViewTemplate=oldAssociationView;
const includeViewTemplate=oldIncludeView;
const associationViewEndRefs=[...new Set(associationViewTemplate.subViews.map((item)=>item.model?.$ref).filter((id)=>id&&id!==associationTemplate._id))];
const newId=()=>crypto.randomBytes(16).toString('base64');

function cloneIds(source){
  const copy=structuredClone(source);const idMap=new Map();
  const collect=(node)=>{if(!node||typeof node!=='object')return;if(node._id)idMap.set(node._id,newId());for(const value of Object.values(node))Array.isArray(value)?value.forEach(collect):value&&typeof value==='object'?collect(value):0;};collect(copy);
  const rewrite=(node)=>{if(!node||typeof node!=='object')return;if(node._id&&idMap.has(node._id))node._id=idMap.get(node._id);if(node.$ref&&idMap.has(node.$ref))node.$ref=idMap.get(node.$ref);for(const value of Object.values(node))Array.isArray(value)?value.forEach(rewrite):value&&typeof value==='object'?rewrite(value):0;};rewrite(copy);
  return copy;
}
function replaceRef(node,from,to){if(!node||typeof node!=='object')return;if(node.$ref===from)node.$ref=to;for(const value of Object.values(node))Array.isArray(value)?value.forEach((item)=>replaceRef(item,from,to)):value&&typeof value==='object'?replaceRef(value,from,to):0;}
function moveView(view,left,top,width,height){
  const dx=left-view.left;const dy=top-view.top;
  const translate=(node,isRoot=false)=>{if(!node||typeof node!=='object')return;if(!isRoot){if(typeof node.left==='number')node.left+=dx;if(typeof node.top==='number')node.top+=dy;}for(const value of Object.values(node))Array.isArray(value)?value.forEach((item)=>translate(item)):value&&typeof value==='object'?translate(value):0;};
  translate(view,true);view.left=left;view.top=top;view.width=width;view.height=height;
  for(const compartment of view.subViews??[])if(compartment._type==='UMLNameCompartmentView'){
    compartment.left=left+12;compartment.top=top+8;compartment.width=width-24;compartment.height=height-16;
    for(const label of compartment.subViews??[])if(label._type==='LabelView'&&label.text){label.left=left+18;label.top=top+12;label.width=width-36;label.height=height-24;label.wordWrap=true;}
  }
}
function makeView(source,modelId,diagramId,oldModelId){const view=cloneIds(source);replaceRef(view,oldModelId,modelId);view.model={$ref:modelId};view._parent={$ref:diagramId};return view;}

const auth=cloneIds(cases.find((item)=>item.name==='Керувати товарами й рецептами'));
auth.name='Автентифікувати запит і перевірити роль';auth._parent={$ref:model._id};
const sourceCase=cases.find((item)=>item.name==='Керувати товарами й рецептами');
const authView=makeView(caseViews.get(sourceCase._id),auth._id,diagram._id,sourceCase._id);
moveView(authView,620,555,280,72);
model.ownedElements.push(auth);cases.push(auth);caseViews.set(auth._id,authView);

const positions=new Map([
 ['Переглянути каталог і партії',[300,120]],
 ['Перевести партію до DISPLAY',[300,260]],
 ['Зареєструвати продаж',[300,400]],
 ['Переглянути FEFO-рекомендацію',[300,540]],
 ['Керувати товарами й рецептами',[620,120]],
 ['Прийняти партію',[620,260]],
 ['Переглянути звіт про списання',[620,400]],
 [auth.name,[620,555]],
]);
for(const useCase of cases){const view=caseViews.get(useCase._id);const [x,y]=positions.get(useCase.name);const label=view.subViews.flatMap((item)=>item.subViews??[]).find((item)=>item._type==='LabelView'&&item.text);if(label)label.text=useCase.name;moveView(view,x,y,useCase===auth?280:280,useCase===auth?72:72);}

const actorPositions=new Map([
  ['Бариста',[18,250]],
  ['Адміністратор',[18,500]],
  ['OIDC Provider',[1020,555]],
]);
for(const actor of actors){const view=actorViews.get(actor._id);const [x,y]=actorPositions.get(actor.name);const label=view.subViews.flatMap((item)=>item.subViews??[]).find((item)=>item._type==='LabelView'&&item.text);if(label)label.text=actor.name;moveView(view,x,y,110,120);}
subject.name='Coffee Shop Resource System';
const oldSubjectLeft=subjectView.left,oldSubjectTop=subjectView.top;
moveView(subjectView,250,55,700,650);
const subjectLabel=subjectView.subViews.flatMap((item)=>item.subViews??[]).find((item)=>item._type==='LabelView'&&item.text);
if(subjectLabel){subjectLabel.text='Coffee Shop Resource System';subjectLabel.left=265;subjectLabel.top=62;subjectLabel.width=280;subjectLabel.height=20;}
void oldSubjectLeft;void oldSubjectTop;

for(const actor of actors)actor.ownedElements=[];
for(const useCase of cases)useCase.ownedElements=[];
const baseViews=[subjectView,...actors.map((actor)=>actorViews.get(actor._id)),...cases.map((useCase)=>caseViews.get(useCase._id))];
diagram.name='Use Case Diagram';
const associationPairs=[
  ['Бариста','Переглянути каталог і партії'],['Бариста','Перевести партію до DISPLAY'],['Бариста','Зареєструвати продаж'],['Бариста','Переглянути FEFO-рекомендацію'],
  ['Адміністратор','Переглянути каталог і партії'],['Адміністратор','Перевести партію до DISPLAY'],['Адміністратор','Переглянути FEFO-рекомендацію'],['Адміністратор','Керувати товарами й рецептами'],['Адміністратор','Прийняти партію'],['Адміністратор','Переглянути звіт про списання'],
  ['OIDC Provider',auth.name],
];
const actorByName=new Map(actors.map((actor)=>[actor.name,actor]));
const caseByName=new Map(cases.map((useCase)=>[useCase.name,useCase]));
const relationViews=[];const allRelations=[];
const point=(view)=>`${Math.round(view.left+view.width/2)}:${Math.round(view.top+view.height/2)}`;
for(const [actorName,caseName]of associationPairs){
  const actor=actorByName.get(actorName),useCase=caseByName.get(caseName);const actorView=actorViews.get(actor._id),useCaseView=caseViews.get(useCase._id);
  const relation=cloneIds(associationTemplate);relation._parent={$ref:actor._id};relation.end1._parent={$ref:relation._id};relation.end2._parent={$ref:relation._id};relation.end1.reference={$ref:actor._id};relation.end2.reference={$ref:useCase._id};actor.ownedElements.push(relation);
  const view=makeView(associationViewTemplate,relation._id,diagram._id,associationTemplate._id);if(associationViewEndRefs[0])replaceRef(view,associationViewEndRefs[0],relation.end1._id);if(associationViewEndRefs[1])replaceRef(view,associationViewEndRefs[1],relation.end2._id);view.tail={$ref:actorView._id};view.head={$ref:useCaseView._id};view.points=`${point(actorView)};${point(useCaseView)}`;relationViews.push(view);allRelations.push(relation);
}
for(const useCase of cases.filter((item)=>item!==auth)){
  const sourceView=caseViews.get(useCase._id);const relation=cloneIds(includeTemplate);relation._parent={$ref:useCase._id};relation.source={$ref:useCase._id};relation.target={$ref:auth._id};useCase.ownedElements.push(relation);
  const view=makeView(includeViewTemplate,relation._id,diagram._id,includeTemplate._id);view.tail={$ref:sourceView._id};view.head={$ref:authView._id};view.points=`${point(sourceView)};${point(authView)}`;relationViews.push(view);allRelations.push(relation);
}

model.ownedElements=[subject,...actors,...cases,diagram];
const container=byId.get(model._parent.$ref);container.name='Coffee Shop Resource System';container.ownedElements=[model];project.name='Coffee Shop Resource System';project.ownedElements=[container];
diagram.ownedViews=[...baseViews,...relationViews];
await fs.writeFile(outputPath,`${JSON.stringify(project,null,'\t')}\n`,'utf8');
console.log(JSON.stringify({outputPath,actors:actors.length,useCases:cases.length,associations:associationPairs.length,includes:cases.length-1,views:diagram.ownedViews.length,modelRelationships:allRelations.length}));
