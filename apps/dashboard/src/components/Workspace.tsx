import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronDown, Search, type LucideIcon } from 'lucide-react';

export function sectionHref(page:string,title:string){return '#'+encodeURIComponent(page)+'/'+encodeURIComponent(title);}

function revealSection(target:HTMLElement){
  for(let parent=target.parentElement;parent;parent=parent.parentElement){if(parent instanceof HTMLDetailsElement)parent.open=true;}
  target.scrollIntoView({block:"start"});target.focus({preventScroll:true});
}

export const sectionId = (title: string) => 'section-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+$/, '');

/** In-page navigation does not change the router, time range, or browser route. */
export function SectionIndex({ sections }: { sections: readonly (readonly [string, string])[] }) {
  const id = useId();
  const [available,setAvailable]=useState<string[]>([]);
  useEffect(()=>{
    let handledHash='',frame=0;
    const update=()=>{
      const next=sections.filter(([,title])=>document.getElementById(sectionId(title))).map(([,title])=>title);
      setAvailable(old=>old.join('|')===next.join('|')?old:next);
      const hash=location.hash;
      if(hash===handledHash)return;
      let title='';
      try{title=decodeURIComponent(hash.slice(1).split('/')[1]??'');}catch{return;}
      if(!title){handledHash=hash;return;}
      if(!sections.some(([,candidate])=>candidate===title))return;
      const target=document.getElementById(sectionId(title));
      if(target){handledHash=hash;revealSection(target);}
    };
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;update();});};
    schedule();
    const observer=new MutationObserver(schedule);
    observer.observe(document.querySelector('.page-content')??document.body,{childList:true,subtree:true});
    window.addEventListener('hashchange',schedule);
    return ()=>{observer.disconnect();window.removeEventListener('hashchange',schedule);if(frame)cancelAnimationFrame(frame);};
  },[sections]);
  const jump = (title: string) => {
    const target = document.getElementById(sectionId(title));
    if (!target) return;
    revealSection(target);
  };
  return <nav className="section-index" aria-label="On this page">
    <span className="section-index-label">On this page</span>
    <div className="section-index-links">
      {sections.map(([label, title]) => <button key={title} type="button" disabled={!available.includes(title)} onClick={() => jump(title)}>{label}</button>)}
    </div>
    <div className="section-index-select">
      <label htmlFor={id}>Jump to section</label>
      <select id={id} value="" onChange={e => jump(e.target.value)}>
        <option value="" disabled>Choose section</option>
        {sections.map(([label, title]) => <option value={title} key={title} disabled={!available.includes(title)}>{label}</option>)}
      </select>
    </div>
  </nav>;
}

export function MetricTile({ icon: Icon, label, value, detail, tone = 'neutral', progress, destination, linkLabel }: {
  icon: LucideIcon; label: string; value: ReactNode; detail: ReactNode;
  tone?: 'neutral' | 'accent' | 'good' | 'warn' | 'bad'; progress?: number | null;
  destination: string; linkLabel: string;
}) {
  return <article className={'metric-tile ' + tone}>
    <div className="metric-tile-top"><span className="metric-icon"><Icon size={19} aria-hidden="true" /></span><span>{label}</span></div>
    <div className="metric-number">{value}</div>
    {progress != null && Number.isFinite(progress) && <div className="metric-track" aria-hidden="true"><div style={{ width: Math.max(0, Math.min(100, progress)) + '%' }} /></div>}
    <div className="metric-detail">{detail}</div>
    <a className="metric-link" href={'#' + encodeURIComponent(destination)}><span>{linkLabel}</span><ArrowUpRight size={14} aria-hidden="true" /></a>
  </article>;
}

export function SectionHeading({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return <div className="section-heading"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{children}</div>;
}

/** Local search; no queries or new subscriptions. */
export function LocalSearch({ value, onChange, label, placeholder }: { value: string; onChange: (value: string) => void; label: string; placeholder: string }) {
  return <label className="local-search"><span className="sr-only">{label}</span><Search size={16} aria-hidden="true" /><input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} type="search" /></label>;
}

/** Mobile navigation behaves like a modal only while open at the mobile breakpoint. */
export function useNavigationDrawer(open: boolean, close: () => void) {
  const drawer = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const media = window.matchMedia('(max-width: 960px)');
    if (!media.matches) { close(); return; }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const frame = requestAnimationFrame(() => (drawer.current?.querySelector<HTMLElement>('[aria-current=page]') ?? drawer.current?.querySelector<HTMLElement>('a,button'))?.focus());
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key !== 'Tab') return;
      const items = Array.from(drawer.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled)') ?? []).filter(el => el.getClientRects().length);
      const first = items[0], last = items[items.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || !drawer.current?.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !drawer.current?.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    const resize = () => { if (!media.matches) close(); };
    document.addEventListener('keydown', key);
    media.addEventListener('change', resize);
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', key);
      media.removeEventListener('change', resize);
      if (media.matches) trigger.current?.focus();
    };
  }, [open, close]);
  return { drawer, trigger };
}

export function DisclosureLabel({ children }: { children: ReactNode }) {
  return <><ChevronDown className="disclosure-chevron" size={17} aria-hidden="true" />{children}</>;
}

/** Keep technical evidence searchable and reachable through existing section links. */
export function DiagnosticDisclosure({title,description,children}:{title:string;description:string;children:ReactNode}){
 return <details className="diagnostic-disclosure"><summary><span><strong>{title}</strong><small>{description}</small></span><ChevronDown size={18} aria-hidden="true"/></summary><div className="diagnostic-body">{children}</div></details>;
}
