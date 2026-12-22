import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { LangProvider } from '../src/i18n/LangContext.jsx';
import LangToggle from '../src/components/LangToggle.jsx';
import Symmetry from '../src/pages/Symmetry.jsx';
import '../src/styles.css';
createRoot(document.getElementById('root')).render(<LangProvider><MemoryRouter><LangToggle /><Symmetry /></MemoryRouter></LangProvider>);
