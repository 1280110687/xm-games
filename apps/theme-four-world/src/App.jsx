import { PerformanceProvider } from './context/PerformanceContext';
import Clubhouse from './clubhouse/Clubhouse';

export default function App() {
    return <PerformanceProvider><Clubhouse /></PerformanceProvider>;
}
