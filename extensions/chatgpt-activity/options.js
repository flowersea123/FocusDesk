const field = document.querySelector('#port');
const papers = document.querySelector('#papers');
const output = document.querySelector('output');
const arxiv = {origins:['https://arxiv.org/*']};
async function loadOptions() {
  const {port = 8787, paperReader} = await chrome.storage.local.get(['port','paperReader']);
  field.value = port;
  papers.checked = Boolean(paperReader && await chrome.permissions.contains(arxiv));
}
void loadOptions();
document.querySelector('form').addEventListener('submit', async event => {
  event.preventDefault();
  const requested = papers.checked;
  try {
    const enabled = requested && await chrome.permissions.request(arxiv);
    if (!requested) await chrome.permissions.remove(arxiv);
    await chrome.storage.local.set({port:field.valueAsNumber, paperReader:enabled});
    papers.checked = enabled;
    output.textContent = requested && !enabled ? '端口已保存；尚未允许 arXiv 访问。' : '已保存';
  } catch {
    await loadOptions();
    output.textContent = '设置未保存，请重试。';
  }
});
