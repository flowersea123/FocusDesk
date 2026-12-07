// Synthetic scenarios. Expected labels never enter a model request.
const point = (source, title, context, extra = {}) => ({ source, title, context, ...extra });
const group = (members, ...names) => ({ members, names });
const scenario = (id, rows, groups) => ({ id, rows, groups });
const browser = 'Chrome', notes = 'Notes', chat = 'Gemini', files = 'Preview';

export const threadCases = [
  scenario('tidal-paper', [
    point(browser, 'Estuary Oxygen Cycling', 'Estuary Oxygen Cycling reports low oxygen near the estuary floor.', {basis:'material'}),
    point(notes, 'Field notebook', 'Estuary Oxygen Cycling compares oxygen levels at two depths.', {basis:'visible-content'}),
    point(chat, 'Old recipe chat', '提问 Explain the depth difference in Estuary Oxygen Cycling. · 答复 The lower water column is isolated.', {basis:'ai-turn'}),
  ], [group([1,2,3], 'Estuary Oxygen', '河口氧', '河口溶氧')]),
  scenario('blue-press', [
    point(browser, '蓝版印刷手册', '蓝版印刷的曝光时间取决于纸张湿度。', {basis:'material'}),
    point(notes, '洗涤时间', '蓝版印刷的洗涤步骤按纸张湿度调整。', {basis:'visible-content'}),
    point(chat, '出行规划', '提问 蓝版印刷怎样判断曝光够不够？ · 答复 先比较测试条。', {basis:'ai-turn'}),
    point('地图', '渡轮时刻', '榆湾渡轮末班时间见港口表。'),
  ], [group([1,2,3], '蓝版', 'cyanotype')]),
  scenario('stale-chat', [
    point(chat, '周预算', '提问 请校对绒羽鸟的冬季迁徙译名。 · 答复 可按迁徙路线核对名称。', {basis:'ai-turn', conversation:'q'}),
    point(notes, '绒羽鸟译名表', '正文字表记录绒羽鸟的冬季迁徙译名。', {basis:'visible-content'}),
    point(chat, '周预算', '提问 北岸公交几点停运？ · 答复 工作日九点半。', {basis:'ai-turn',conversation:'q'}),
  ], [group([1,2], '绒羽鸟', '迁徙译名')]),
  scenario('two-sediments', [
    point(files,'Delta Silt Atlas','Delta Silt Atlas samples river sediment before storms.',{basis:'material'}),
    point(notes,'河泥笔记','Delta Silt Atlas 的取样时间在暴雨之前。',{basis:'visible-content'}),
    point(files,'Alpine Silt Atlas','Alpine Silt Atlas samples mountain sediment after snowmelt.',{basis:'material'}),
    point(chat,'山泥','提问 Alpine Silt Atlas 的采样安排是什么？ · 答复 融雪之后。',{basis:'ai-turn'}),
  ],[group([1,2],'Delta','河泥','河口'),group([3,4],'Alpine','山泥','高山')]),
  scenario('same-visit', [
    point(browser,'箱线图的中位数','箱线图中横线表示样本中位数。',{basis:'visible-content',anchor:'visit-a'}),
    point(browser,'四分位距','箱线图使用四分位距标记须线边界。',{basis:'visible-content',anchor:'visit-a'}),
    point(browser,'异常值','箱线图把远离须线的样本标为异常值。',{basis:'visible-content',anchor:'visit-a'}),
  ],[group([1,2,3],'箱线图','箱形图','box plot','boxplot')]),
  scenario('bicycle-detour',[
    point('邮件','轮轴返修单 LT-57','自行车轮轴返修单 LT-57 要补充照片。'),
    point(browser,'钟楼音乐会','室内乐音乐会介绍莫扎特曲目。'),
    point('维修平台','返修状态','页面显示轮轴返修单 LT-57 等待补充照片。'),
  ],[group([1,3],'轮轴','LT-57','LT57')]),
  scenario('no-connection',[
    point(browser,'盐度校准','电导率仪用标准盐水校准。',{basis:'material'}),
    point(notes,'排练座位','下次弦乐排练把大提琴放在后排。',{basis:'visible-content'}),
    point(chat,'新会话','提问 石榴树何时修枝？ · 答复 落叶后。',{basis:'ai-turn'}),
  ],[]),
  scenario('only-titles',[
    point('Codex','未命名对话','仅有窗口标题，未取得当前请求。',{conversation:'stale'}),
    point('Codex','未命名对话','同一窗口仍在前台，没有正文。',{conversation:'stale'}),
    point(browser,'Google Chrome','只有应用名称。'),
  ],[]),
  scenario('documentation-example',[
    point(notes,'设计审阅','提问 如何设计示例数据？例子里可以写「水表换新」来演示筛选。 · 答复 使用虚拟记录。',{basis:'ai-turn'}),
    point(browser,'水表换新','市政表单记录实际水表换新预约。',{basis:'material'}),
  ],[]),
  scenario('separate-owners',[
    point(browser,'烟道巡检','东楼的烟道巡检需要核实阀门编号。',{basis:'material',taskId:'east',manual:true}),
    point(notes,'烟道巡检','西楼烟道巡检记录阀门编号。',{basis:'visible-content',taskId:'west',manual:true}),
  ],[]),
  scenario('stained-glass',[
    point('设计手册','琥珀玻璃配色','琥珀玻璃在阴天需要提高对比度。',{basis:'material'}),
    point(notes,'教堂花窗','笔记比较琥珀玻璃在背光下的颜色。',{basis:'visible-content'}),
    point('Calendar','借球拍','运动馆预约场地和球拍。'),
  ],[group([1,2],'琥珀玻璃','琥珀','amber glass')]),
  scenario('form-still-open',[
    point('邮件','榉木展位申请','榉木展位申请需要平面草图。'),
    point(browser,'榉木展位申请草稿','榉木展位申请的表单仍有“提交”按钮，未见回执。',{basis:'material'}),
  ],[group([1,2],'榉木','展位')]),
  scenario('course-two-tasks',[
    point(chat,'概率讨论','提问 风车测量误差用哪个估计量？ · 答复 用重复读数比较偏差。',{basis:'ai-turn',conversation:'f'}),
    point('统计笔记','风车测量误差','风车测量误差采用五次重复读数。',{basis:'visible-content'}),
    point(chat,'概率讨论','提问 怎么烤海盐面包？ · 答复 先给面团发酵。',{basis:'ai-turn',conversation:'f'}),
    point(browser,'海盐面包','海盐面包在烘烤前需要二次发酵。',{basis:'material'}),
  ],[group([1,2],'风车','测量误差'),group([3,4],'海盐','面包')]),
  scenario('search-rows',[
    point('Gemini','Gemini','可见侧栏 Searched…；无完整搜索词或答复。'),
    point('Gemini','Gemini','可见列表 Searched…；主题未知。'),
  ],[]),
  scenario('single-product-not-brand',[
    point(browser,'Orison glaze','Orison pottery glaze is fired at low heat.',{basis:'material'}),
    point(notes,'Orison payroll','Orison payroll records tax withholding for August.',{basis:'visible-content'}),
  ],[]),
  scenario('build-no-receipt',[
    point('IDE','针织图谱导出','针织图谱导出时缺少网格图例。',{basis:'visible-content'}),
    point(chat,'旧请求','提问 针织图谱导出漏掉图例该查哪里？ · 答复 可核对渲染参数，尚无成功记录。',{basis:'ai-turn'}),
  ],[group([1,2],'针织图谱','针织','网格图例')]),
  scenario('translations',[
    point(files,'霞湾潮汐公告','霞湾潮汐公告写明低潮时关闭东侧入口。',{basis:'material'}),
    point('Codex','未命名对话','提问 帮我翻译霞湾潮汐公告里关于关闭入口的一段。 · 答复 译稿已经显示，未见送达回执。',{basis:'ai-turn'}),
    point('录音','新录音','音频设备显示增益和波形。'),
  ],[group([1,2],'霞湾','潮汐公告')]),
  scenario('two-single-unrelated',[
    point('Terminal','构建日志','当前构建正在生成沙漏图标。',{basis:'visible-content'}),
    point('Mail','信箱','公交月票的发票已到信箱。'),
  ],[]),
  scenario('patina-return',[
    point(browser,'Copper Patina Guide','Copper Patina Guide compares vinegar and salt solutions.',{basis:'material'}),
    point('Clock','闹钟','看见一排闹钟开关。'),
    point(notes,'材料清单','Copper Patina Guide specifies a vinegar solution and copper strips.',{basis:'visible-content'}),
  ],[group([1,3],'Copper Patina','铜锈','铜绿')]),
  scenario('night-astronomy',[
    point('阅读器','夜蛾陷阱的光谱','紫外灯会影响夜蛾陷阱的样本构成。',{basis:'material'}),
    point('阅读器','夜空光谱校准','恒星光谱校准要减去背景光。',{basis:'material'}),
  ],[]),
];

const page = (id, view, app, heading, lines, subject, quotes, extra = {}) =>
  ({ id, view, app, heading, lines, subject, quotes, ...extra });

export const visualCases = [
  page('oyster','article','Estuary Journal','Seasonal Oyster Growth',['Shell width increased in sheltered beds.','Winter samples were counted at low tide.'],['Seasonal Oyster Growth'],['sheltered beds','counted at low tide'],{kind:'paper'}),
  page('solar','manual','工程手册','硅片表面清洗',['流水冲洗可以去除松散颗粒。','每次漂洗后需要更换容器中的纯水。'],['硅片表面清洗'],['松散颗粒','容器中的纯水']),
  page('quartz','chat','Assistant','Quartz Clock Drift',['Temperature shifts change the resonant frequency.','Daily drift was compared with a reference clock.'],['Quartz Clock Drift'],['resonant frequency','reference clock']),
  page('fungi','slide','生态学课件','真菌孢子的传播',['孢子的沉降速度受空气湿度影响。','风向改变后要重新布置采样位置。'],['真菌孢子的传播','真菌孢子'],['空气湿度','布置采样位置']),
  page('ceramic','article','Materials','Ceramic Firing Curves',['Slow cooling reduces thermal stress in fired tiles.','The control sample cooled in dry air.'],['Ceramic Firing Curves'],['thermal stress','cooled in dry air'],{kind:'paper',full:true,section:'Cooling stage'}),
  page('lamp','manual','修复笔记','铜灯划痕修复',['先用软刷清理表面灰尘。','最后在背面测试抛光剂的效果。'],['铜灯划痕修复'],['表面灰尘','测试抛光剂']),
  page('ferries','notice','Transport notice','Harbor Ferry Reschedule',['Morning departures now use the eastern pier.','Passengers should keep the original booking.'],['Harbor Ferry Reschedule'],['eastern pier','original booking']),
  page('turbine','chat','学习助手','水轮机的空化',['局部压力下降时可能形成气泡。','气泡破裂会冲蚀叶片表面。'],['水轮机的空化','水轮机'],['可能形成气泡','冲蚀叶片表面']),
  page('woven','manual','Field Guide','Woven Reed Baskets',['Thicker reeds form the foundation of the basket.','The final row uses flexible stems.'],['Woven Reed Baskets'],['foundation of the basket','flexible stems']),
  page('page-counter','article','Document viewer','River Ice Dynamics',['Surface cracks appear near the bank after thaw.','The team measured water speed beneath the ice.'],['River Ice Dynamics'],['near the bank','beneath the ice'],{kind:'paper',full:true,section:'Winter fieldwork',counter:'4 / 16'}),
  page('incline','slide','物理实验','斜面摩擦测量',['每一组实验先校准角度尺。','滑块需要从相同位置释放。'],['斜面摩擦测量'],['校准角度尺','相同位置释放']),
  page('seed-bank','work','Survey notebook','Seed Bank Inventory',['Store dry seeds in labeled paper envelopes.','Keep a second sample for the germination trial.'],['Seed Bank Inventory'],['paper envelopes','germination trial'],{full:true,section:'Spring intake'}),
  page('draft','composer','助手','给助手发送消息',['请帮我写一份列车噪声说明。','尚在输入，等待发送'],[],[]),
  page('search','search','Gemini','Search activity',['Searched coastal erosion…','Searched stone gardens…','Searched harbour layout…'],[],[]),
  page('other-tab','tabs','Web browser','Recent tabs',['Lunar Soil Observations','Autumn planting calendar','Folding boat instructions'],[],[]),
  page('login','login','Account','Sign in',['Account name','Password','Continue'],[],[]),
  page('aside','sidebar','Assistant','Conversation history',['循环伏安测量','燃料成本预算','氯化银分析'],[],[]),
  page('menu','menu','File viewer','Open Recent',['MountainSurvey.pdf','CostReview.pdf','LacquerGuide.pdf'],[],[]),
  page('action','composer','Mail · Draft','New message',['Subject','Please find the flight notes attached.','Send'],[],[],{full:true,noClaim:true}),
  page('status-only','status','Activity','Retrieving sources…',['Working…','Searched…','Loading…'],[],[]),
];
