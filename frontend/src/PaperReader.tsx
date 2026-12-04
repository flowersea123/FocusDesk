import { useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url';
import { EventBus, PDFLinkService, PDFViewer, RenderingStates } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import { pageFromHash, paperLocation, watchVisiblePage } from './paper-location';
import brandMark from './assets/focusdesk-mark.svg';
import './paper-reader.css';

GlobalWorkerOptions.workerSrc = workerUrl;
const resources = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : '/assets/pdfjs/';

async function post<T>(route: string, body: object, signal: AbortSignal): Promise<T> {
  const response = await fetch('/api/v1/paper-reader/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : '工作台无法读取论文，请重试。');
  return data;
}

interface OpenedPaper { visitId: string; title: string; pdfUrl: string }
interface SavedPage { recorded: boolean; reason?: string; taskId?: string | null }

export default function PaperReader() {
  const id = paperLocation(new URLSearchParams(location.search).get('paper') || '')?.id;
  const container = useRef<HTMLDivElement>(null);
  const viewer = useRef<PDFViewer | null>(null);
  const [input, setInput] = useState('');
  const [title, setTitle] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!id || !container.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    let loading: ReturnType<typeof getDocument> | undefined;
    let tracker: ReturnType<typeof watchVisiblePage> | undefined;
    let pdfViewer: PDFViewer | undefined;
    const viewport = container.current;
    async function start() {
      const visit = await post<OpenedPaper>('open', { id }, signal);
      if (signal.aborted) return;
      setTitle(visit.title);
      document.title = visit.title + ' · FocusDesk';
      loading = getDocument({ url: visit.pdfUrl, cMapUrl: resources + 'cmaps/', cMapPacked: true,
        standardFontDataUrl: resources + 'standard_fonts/', wasmUrl: resources + 'wasm/', iccUrl: resources + 'iccs/' });
      const pdf = await loading.promise;
      if (signal.aborted) return;
      const bus = new EventBus();
      const links = new PDFLinkService({ eventBus: bus, externalLinkTarget: 2 });
      const reader = new PDFViewer({ container: viewport, eventBus: bus, linkService: links, annotationEditorMode: -1 });
      pdfViewer = reader;
      viewer.current = reader;
      links.setViewer(reader);
      links.setDocument(pdf);
      const rendered = new Set<number>();
      let initialised = false;
      tracker = watchVisiblePage(() => {
        const number = reader.currentPageNumber;
        if (!initialised || !rendered.has(number)) return;
        const sheet = reader.getPageView(number - 1);
        if (!sheet || sheet.renderingState !== RenderingStates.FINISHED) return;
        const rect = sheet.div.getBoundingClientRect(), frame = viewport.getBoundingClientRect();
        if (Math.min(rect.bottom, frame.bottom) > Math.max(rect.top, frame.top) &&
            Math.min(rect.right, frame.right) > Math.max(rect.left, frame.left)) return number;
      }, async (number, sequence) => {
        try {
          const saved = await post<SavedPage>('page', { visitId: visit.visitId, page: number, total: pdf.numPages, sequence }, signal);
          if (signal.aborted) return true;
          if (reader.currentPageNumber === number) {
            const position = "Recorded through page " + number + " page";
            setStatus(saved.recorded ? position + (saved.taskId ? " · Task matched" : " · No task matched") :
              saved.reason === 'duplicate' ? position : saved.reason === 'policy' ? "Reading tracking off" : "Recording paused");
          }
          return saved.recorded || saved.reason === 'duplicate';
        } catch (e) {
          if (!signal.aborted && reader.currentPageNumber === number) setStatus(e instanceof Error ? e.message : "Record not saved");
          return false;
        }
      });
      bus.on('pagesinit', () => {
        reader.currentScaleValue = 'page-width';
        const first = Math.min(pageFromHash(location.hash), pdf.numPages);
        reader.currentPageNumber = first;
        history.replaceState(null, '', '#page=' + first);
        setPage(first);
        setTotal(pdf.numPages);
        initialised = true;
        tracker?.check();
      });
      bus.on('pagechanging', ({pageNumber}: {pageNumber: number}) => {
        setPage(pageNumber);
        setStatus('');
        if (initialised) history.replaceState(null, '', '#page=' + pageNumber);
        tracker?.check();
      });
      bus.on('pagerendered', ({pageNumber, error}: {pageNumber: number; error?: unknown}) => {
        if (error) {
          rendered.delete(pageNumber);
          if (reader.currentPageNumber === pageNumber) setError('这一页未能完整显示，请重新载入论文。');
        } else rendered.add(pageNumber);
        tracker?.check();
      });
      bus.on('updateviewarea', () => tracker?.check());
      reader.setDocument(pdf);
    }
    void start().catch(e => { if (!signal.aborted) setError(e instanceof Error ? e.message : '论文未能加载。'); });
    return () => {
      controller.abort();
      tracker?.stop();
      if (pdfViewer) pdfViewer.setDocument(null!);
      viewer.current = null;
      void loading?.destroy();
    };
  }, [id]);

  if (!id) return <main className="paper-reader-start">
    <a className="paper-reader-brand" href="/"><img src={brandMark} alt=""/>FocusDesk</a>
    <a className="paper-back" href="/">← Back to workspace</a><p className="paper-eyebrow">留一段时间，认真读一篇</p><h1>Open paper</h1>
    <form onSubmit={e => {
      e.preventDefault();
      const paper = paperLocation(input);
      if (!paper) { setError('请输入有效的 arXiv 链接或论文编号。'); return; }
      location.assign('/?paper=' + encodeURIComponent(paper.id) + '#page=' + paper.page);
    }}>
      <label htmlFor="paper-link">arXiv URL or paper ID</label>
      <input type="text" id="paper-link" value={input} autoFocus required onChange={e => { setInput(e.target.value); setError(''); }} placeholder="例如 1706.03762"/>
      <button type="submit">Read PDF</button>
    </form>
    {error && <p role="alert">{error}</p>}
    <p>开启工作台录制后，读到的页码会自动记入今日时间轴。</p>
  </main>;
  const go = (next: number) => { if (viewer.current) viewer.current.currentPageNumber = next; };
  return <main className="paper-reader">
    <header><a className="paper-reader-brand" href="/"><img src={brandMark} alt=""/><span>FocusDesk</span></a>
      <a href="/">Back to workspace</a><a href="/?paper=">Open another paper</a><h1>{title || "Opening paper…"}</h1>
      <a href={'https://arxiv.org/pdf/' + id + '#page=' + page + '&focusdesk=off'}>View original PDF</a>
      <div className="paper-reader-controls"><button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => go(page - 1)}>Previous page</button>
        <span aria-label="Current page">{total ? page + ' / ' + total : '…'}</span>
        <button type="button" aria-label="Next page" disabled={!total || page >= total} onClick={() => go(page + 1)}>Next page</button></div>
      <small role="status">{status}</small>
    </header>
    {error && <p role="alert">{error} <button type="button" onClick={() => location.reload()}>Reload</button></p>}
    <div className="paper-reader-body"><div className="paper-reader-pages" ref={container} tabIndex={0} aria-label="Paper text"><div className="pdfViewer"/></div></div>
  </main>;
}
