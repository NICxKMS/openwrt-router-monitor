import { Component, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { Button, Card } from './ui/primitives';
export class PageBoundary extends Component<{children:ReactNode;workspace?:boolean;resetKey?:string},{failed:boolean;resetKey?:string}>{
  state={failed:false,resetKey:this.props.resetKey};
  static getDerivedStateFromProps(props:{resetKey?:string},state:{failed:boolean;resetKey?:string}){return props.resetKey!==state.resetKey?{failed:false,resetKey:props.resetKey}:null;}
  static getDerivedStateFromError(){return {failed:true};}
  private focusRecovery=(node:HTMLParagraphElement|null)=>{if(node)node.focus();};
  render(){return this.state.failed?<Card className="ui04-recovery" title={this.props.workspace?"Workspace could not load":"Section could not load"}><p role="alert" tabIndex={-1} ref={this.focusRecovery} className="ui04-recovery-message"><CircleAlert size={19} aria-hidden="true"/>{this.props.workspace?"The workspace is unavailable. You can try reloading the application.":"This section could not be displayed. You can continue using the workspace. Try another workspace section using the navigation, then return here to try again."}</p><p className="small muted">Reloading the entire application may discard unsaved local work.</p><Button onClick={()=>window.location.reload()}>Reload application</Button></Card>:this.props.children;}
}
