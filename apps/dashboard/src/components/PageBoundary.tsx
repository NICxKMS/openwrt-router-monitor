import { Component, type ReactNode } from 'react';
import { Button, Card } from './ui/primitives';
export class PageBoundary extends Component<{children:ReactNode;workspace?:boolean;resetKey?:string},{failed:boolean;resetKey?:string}>{
  state={failed:false,resetKey:this.props.resetKey};
  static getDerivedStateFromProps(props:{resetKey?:string},state:{failed:boolean;resetKey?:string}){return props.resetKey!==state.resetKey?{failed:false,resetKey:props.resetKey}:null;}
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?<Card title={this.props.workspace?"Workspace could not load":"Section could not load"}><p role="alert">{this.props.workspace?"The workspace is unavailable. Reload to get the latest application files.":"This page failed to load. You can continue using the workspace or reload to get the latest application files."}</p><Button onClick={()=>window.location.reload()}>Reload application</Button></Card>:this.props.children;}
}
