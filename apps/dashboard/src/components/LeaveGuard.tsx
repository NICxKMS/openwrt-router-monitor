import { createContext, useContext, useLayoutEffect } from 'react';

export type LeaveCheck=()=>string|null;
export const LeaveGuardContext=createContext<((check:LeaveCheck)=>()=>void)|null>(null);

// The shell asks for a reason, without storing draft contents or credentials.
export function useLeaveGuard(check:LeaveCheck){
 const register=useContext(LeaveGuardContext);
 useLayoutEffect(()=>{
   const unregister=register?.(check);
   const beforeUnload=(event:BeforeUnloadEvent)=>{
     if(check()){event.preventDefault();event.returnValue='';}
   };
   window.addEventListener('beforeunload',beforeUnload);
   return ()=>{unregister?.();window.removeEventListener('beforeunload',beforeUnload);};
 },[register,check]);
}
