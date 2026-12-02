import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationTopicLinks, groundedTopicAction } from '../src/storyline-topics.ts';

const row = (minute,question,reply,chat='chat-1') => ({
  id:String(minute), at:new Date(Date.UTC(2026,10,20,9,minute)).toISOString(), conversationId:chat,
  topic:{question,reply,label:''},
});

test('a concrete object links requests, a diagnostic answer and a short follow-up before model summaries are available',()=>{
  const points = [
    row(0,'为什么会有余额报错？','充值页面显示额度不足，服务通知说明可输入充值卡。'),
    row(5,'请查一下充值卡在哪封邮件里','找到了邮件中的充值卡。'),
    row(6,'之前帮我充值了吗','只核对了充值卡，仍没有提交。'),
    row(8,'核对充值卡是否到账','本次查询没有充值卡到账回执。'),
    row(10,'换个问题，运动场开放吗？','今天开放。'),
    row(12,'找到充值卡了吗？','请联系发卡方。','chat-2'),
    row(115,'在哪里申请充值卡？','申请页有说明。'),
  ];
  const links = conversationTopicLinks(points);
  assert.deepEqual(links.map(g=>g.evidenceIds),[['0','5','6','8']]);
  assert.match(links[0].title,/充值卡/);
});

test('shared application names, generic instructions and redaction markers do not establish a topic',()=>{
  const data = [
    row(1,'请帮我检查 Codex 设置','请重新打开系统设置。'),
    row(2,'请帮我检查 Codex 设置','页面显示更新状态。'),
    row(3,'[已隐藏]','核对[链接]。'), row(4,'[已隐藏]','核对[链接]。'),
  ];
  assert.deepEqual(conversationTopicLinks(data),[]);
});

test('another object in a different clause does not supply the requested action',()=>{
  const turns=[
    {question:'先比较 Atlas 文档，然后配置打印机。',reply:'已打开 Atlas 的客户端说明。'},
    {question:'继续解释 Atlas 的功能。',reply:'文档提到 Atlas 可以使用多个接口。'}
  ];
  assert.equal(groundedTopicAction('atlas',turns),undefined);
});
