// Fresh V2 preferences never import or read V1's nicx: namespace.
const prefix='nicx-v2:';
export function readPreference<T>(key:string,fallback:T):T{
 try{const value=localStorage.getItem(prefix+key);return value?JSON.parse(value) as T:fallback;}catch{return fallback;}
}
export function writePreference(key:string,value:unknown){
 try{localStorage.setItem(prefix+key,JSON.stringify(value));}catch{/* Storage may be disabled. */}
}

export type Theme = 'light' | 'dark';

/** The only persisted appearance preference is this explicit two-value enum. */
export function readTheme(): Theme {
 return readPreference<unknown>('theme','dark') === 'light' ? 'light' : 'dark';
}

/** Keep the root, native color scheme (CSS) and optional browser chrome in sync. */
export function applyTheme(theme:Theme):void {
 document.documentElement.dataset.theme=theme;
 const color=document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
 const value=color?.dataset[theme];
 if(color&&value)color.content=value;
}

export function persistTheme(theme:Theme):void {
 applyTheme(theme);
 writePreference('theme',theme);
}
