import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../design/tokens.css';
import '../design/base.css';
import '../design/shared.css';
import '../macro/macro.css';
import { Macro } from '../macro/Macro';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Macro />
  </StrictMode>,
);
