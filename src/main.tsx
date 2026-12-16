/**
 * Application entry point for SmartSales POS.
 * Loads global styles and mounts the root React component into the DOM inside StrictMode.
 */
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Mount the React application into the #root container defined in index.html
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
