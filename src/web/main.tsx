import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { installArrowNavigation } from './arrowNav';
import { installEscBack } from './escBack';

// ↑ ↓ ← → move between buttons and boxes everywhere in the app
installArrowNavigation();
// Esc = Back (closes pop-ups first, as before)
installEscBack();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
