const paths = {
  today: <><rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><path d="M3.5 9h17M9 9v11.5"/></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M7.5 3v4m9-4v4M3.5 10h17M8 14h1m4 0h1"/></>,
  review: <><path d="M4 19.5h16M6.5 15v-4m5.5 4V5m5.5 10V9"/></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4.5 7 7.5 6 7.5-6"/></>,
  screen: <><rect x="3" y="4" width="18" height="13" rx="2.5"/><path d="M12 17v3m-4 0h8"/></>,
  connect: <><path d="m13 8 2-2a4 4 0 0 1 5.7 5.6L17 15a4 4 0 0 1-5.7 0M11 16l-2 2a4 4 0 0 1-5.7-5.6L7 9a4 4 0 0 1 5.7 0"/></>,
  menu: <path d="M4.5 6.5h15m-15 5.5h15m-15 5.5h15"/>,
  close: <path d="m6 6 12 12M6 18 18 6"/>,
  refresh: <><path d="M19.5 10a7.5 7.5 0 1 0-.8 6M19.5 4.5V10H14"/></>,
  'arrow-up-right': <path d="M6 18 18 6M7.5 6H18v10.5"/>,
  'chevron-left': <path d="m14.5 5-7 7 7 7"/>,
  'chevron-right': <path d="m9.5 5 7 7-7 7"/>,
  plus: <path d="M12 5v14M5 12h14"/>,
  paper: <><path d="M4 5.5c3.4-.9 6-.3 8 1.1 2-1.4 4.6-2 8-1.1v13c-3.4-.9-6-.3-8 1.1-2-1.4-4.6-2-8-1.1zM12 6.6v13"/></>,
  list: <><path d="M8.5 6h11m-11 6h11m-11 6h11"/><path d="M4.5 6h0m0 6h0m0 6h0"/></>,
  play: <path d="m8 4.5 11 7.5-11 7.5z"/>,
  clock: <><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/></>,
};

export function DeskIcon({name, size=18}: {name:keyof typeof paths; size?:number}) {
  return <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}
