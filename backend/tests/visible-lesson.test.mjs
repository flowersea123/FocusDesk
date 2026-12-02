import test from 'node:test';
import assert from 'node:assert/strict';
import { corroboratedCropTopic, cropFromText } from '../src/visible-lesson.ts';

const box = (text,x,y,width,height=16) => ({text,x,y,width,height});
const body = 'The figures show how much the routes cost over one week.';
const body2 = 'The daily pass covers both the bus and the tram.';
const support = (heading,rows,quote=body) => {
  const crop = cropFromText({width:800,height:600,boxes:rows},'Google Chrome');
  return corroboratedCropTopic({taskLabel:heading,bodyQuote:quote,surfaceKind:'reading'},crop.lines,crop.layout);
};
const info = [box(body,90,172,488),box(body2,90,195,458)];

test('a complete short heading above corroborating prose survives, including a repeated browser tab', () => {
  for (const heading of ['Fares','票价','PCA','Vitamin A']) {
    assert.equal(support(heading,[box(heading,130,16,57,12),box(heading,90,112,85,28),...info])?.title,heading);
  }
});

test('headings must match an entire visible line and remain away from the crop edges', () => {
  assert.equal(support('SecAlign: Defe',[box('SecAlign: Defending a research system',90,112,420,28),...info]),undefined);
  assert.equal(support('SecAlign: Defe',[box('SecAlign: Defe',90,112,709,28),...info]),undefined);
  assert.equal(support('SecAlign: Defe',[box('SecAlign: Defe…',90,112,210,28),...info]),undefined);
  assert.equal(support('SecAlign: Defe…',[box('SecAlign: Defe…',90,112,210,28),...info]),undefined);
  assert.equal(support('GRAB A',[box('GRAB A',90,112,110,28),...info]),undefined);
  assert.equal(support('Routes',[box('Routes',1,112,110,28),...info]),undefined);
});

test('a sidebar, control row or footer cannot borrow text from a separate part of the page', () => {
  assert.equal(support('Routes',[box('Routes',650,112,85,20),...info]),undefined);
  assert.equal(support('Overview',[box('Overview',90,112,85,20),box('Download',200,112,85),box('Export',315,113,50),...info]),undefined);
  assert.equal(support('Unrelated tab',[box('Unrelated tab',90,60,96,14),box('City travel guide',90,112,280,32),...info]),undefined);
  assert.equal(support('隐私权政策',[...info,box('隐私权政策',90,570,77),box('服务条款',185,570,66)]),undefined);
  assert.equal(support('隐私权政策',[box('隐私权政策',90,112,79,18),box('服务条款',190,112,65),...info]),undefined);
});

test('an actual policy article with a main heading and two lines of prose remains readable', () => {
  const paragraphs = [box('我们会在你同意后保存本次行程使用的语言和显示设置。',90,172,515),
    box('你可以在账户设置中随时查看或更改这些保存选项。',90,195,450)];
  const selected = support('隐私权政策',[box('隐私权政策',90,112,179,30),...paragraphs],paragraphs[0].text);
  assert.equal(selected?.title,'隐私权政策');
});
