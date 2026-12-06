import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App';
import {applyTheme, readTheme} from './lib/v2-preferences';
import {currentDashboardChannel} from './lib/release-channel';
import './styles.css';

applyTheme(readTheme());
const channel=currentDashboardChannel();
document.title=channel ? 'Nicx Router Monitor · '+channel : 'Nicx Router Monitor';
const root=document.getElementById('root');
if(!root)throw new Error('Dashboard entry is unavailable.');
createRoot(root).render(<StrictMode><App/></StrictMode>);
