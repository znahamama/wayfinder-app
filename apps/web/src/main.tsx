import './strictCsp';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import '@fontsource/plus-jakarta-sans/400.css';
import '@fontsource/plus-jakarta-sans/500.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles.css';
import './styles/planning.css';
import './styles/trip.css';
import './styles/live.css';
import './styles/preview.css';
import './preferences/preferences.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
