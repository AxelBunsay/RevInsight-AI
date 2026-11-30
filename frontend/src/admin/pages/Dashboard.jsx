import { useOutletContext } from 'react-router-dom';
import DashboardView from './DashboardView';

function Dashboard() {
  return <DashboardView dashboard={useOutletContext() || {}} />;
}

export default Dashboard;
