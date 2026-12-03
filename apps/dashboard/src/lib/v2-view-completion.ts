import {useLayoutEffect,useRef} from 'react';

// Tie a view-level completion to the committed lifetime of its keyed view,
// not merely the device ID (a later visit may select the same device).
export function useViewCompletion<T>(current:(value:T)=>void,detached:()=>void){
 const active=useRef(false);
 useLayoutEffect(()=>{
  active.current=true;
  return()=>{active.current=false;};
 },[]);
 return (value:T)=>{
  if(active.current)current(value);
  else detached();
 };
}
