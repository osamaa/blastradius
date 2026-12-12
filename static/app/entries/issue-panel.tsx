import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../design/tokens.css';
import '../design/base.css';
import '../design/shared.css';
import '../issue-panel/issue-panel.css';
import { IssuePanel } from '../issue-panel/IssuePanel';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <IssuePanel />
  </StrictMode>,
);
