import { Routes, Route, Navigate } from 'react-router-dom';
import { LandingPage } from '../components/LandingPage';
import { DashboardLayout } from '../layouts/DashboardLayout';
import { WalletSection } from '../components/WalletSection';
import { ExchangeRates } from '../components/ExchangeRates';
import { BuyPxoWithDigitalDollars } from '../components/BuyPxoWithDigitalDollars';
import { SellPxoWithDigitalDollars } from '../components/SellPxoWithDigitalDollars';
import { TransactionHistory } from '../components/TransactionHistory';
import { ProductSection } from '../components/ProductSection';
import { KYCSettings } from '../components/settings/KYCSettings';
import { BuyPxoPage } from '../components/fiat/BuyPxoPage';
import { RedeemPxoPage } from '../components/fiat/RedeemPxoPage';
import { InvestmentsPage } from '../components/investments/InvestmentsPage';
import { FixedTermPage } from '../components/cd/FixedTermPage';
import { KycAdminPage } from '../components/kyc/KycAdminPage';
import { UserAdminPage } from '../components/admin/UserAdminPage';
import { WalletStatusPage } from '../components/admin/WalletStatusPage';
import { PricingRulesAdminPage } from '../components/admin/PricingRulesAdminPage';
import { FeeRangesAdminPage } from '../components/admin/FeeRangesAdminPage';
import { MaturityTermsAdminPage } from '../components/admin/MaturityTermsAdminPage';
import { InvestmentTypesAdminPage } from '../components/admin/InvestmentTypesAdminPage';
import { CdPayoutsAdminPage } from '../components/admin/CdPayoutsAdminPage';
import { MockDepositPage } from '../components/qa/MockDepositPage';
import { KYCGuard } from '../components/guards/KYCGuard';
import { RequireAuth } from './RequireAuth';
import { RequireGuest } from './RequireGuest';
import { PATHS } from './paths';

// QA-only routes gated by the env flag. When false, the routes are not
// added to the router at all — direct URL navigation hits the 404 fallback.
const MOCK_DEPOSITS_ENABLED =
  import.meta.env.VITE_MOCK_DEPOSITS_ENABLED === 'true';

const DASHBOARD_ROUTES = [
  { path: PATHS.dashboard.wallet, element: <WalletSection /> },
  {
    path: PATHS.dashboard.exchange,
    element: (
      <KYCGuard>
        <ExchangeRates />
      </KYCGuard>
    ),
  },
  {
    path: PATHS.dashboard.exchangeBuy,
    element: (
      <KYCGuard>
        <BuyPxoWithDigitalDollars />
      </KYCGuard>
    ),
  },
  {
    path: PATHS.dashboard.exchangeSell,
    element: (
      <KYCGuard>
        <SellPxoWithDigitalDollars />
      </KYCGuard>
    ),
  },
  { path: PATHS.dashboard.fiatBuy, element: (
    <KYCGuard>
      <BuyPxoPage />
    </KYCGuard>
  ) },
  { path: PATHS.dashboard.fiatRedeem, element: (
    <KYCGuard>
      <RedeemPxoPage />
    </KYCGuard>
  ) },
  { path: '/dashboard/fiat', element: <Navigate to={PATHS.dashboard.fiatBuy} replace /> },
  { path: PATHS.dashboard.products, element: <ProductSection /> },
  // KYC-gated like the other money paths; the backend enforces it too.
  { path: PATHS.dashboard.investments, element: (
    <KYCGuard>
      <InvestmentsPage />
    </KYCGuard>
  ) },
  { path: PATHS.dashboard.investmentDetailPattern, element: (
    <KYCGuard>
      <FixedTermPage />
    </KYCGuard>
  ) },
  { path: PATHS.dashboard.insights, element: <TransactionHistory /> },
  { path: PATHS.dashboard.settings, element: <KYCSettings /> },
  { path: PATHS.dashboard.adminKyc, element: <KycAdminPage /> },
  { path: PATHS.dashboard.adminUsers, element: <UserAdminPage /> },
  { path: PATHS.dashboard.adminWalletStatus, element: <WalletStatusPage /> },
  { path: PATHS.dashboard.adminPricingRules, element: <PricingRulesAdminPage /> },
  { path: PATHS.dashboard.adminFeeRanges, element: <FeeRangesAdminPage /> },
  { path: PATHS.dashboard.adminMaturityTerms, element: <MaturityTermsAdminPage /> },
  { path: PATHS.dashboard.adminInvestmentTypes, element: <InvestmentTypesAdminPage /> },
  { path: PATHS.dashboard.adminCdPayouts, element: <CdPayoutsAdminPage /> },
  ...(MOCK_DEPOSITS_ENABLED
    ? [{ path: PATHS.dashboard.qaMockDeposit, element: <MockDepositPage /> }]
    : []),
];

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<RequireGuest />}>
        <Route path={PATHS.home} element={<LandingPage />} />
      </Route>
      <Route element={<RequireAuth />}>
        <Route path={PATHS.dashboard.root} element={<DashboardLayout />}>
          <Route index element={<Navigate to={PATHS.dashboard.wallet} replace />} />
          {DASHBOARD_ROUTES.map(({ path, element }) => (
            <Route key={path} path={path} element={element} />
          ))}
          <Route path="*" element={<Navigate to={PATHS.dashboard.wallet} replace />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to={PATHS.home} replace />} />
    </Routes>
  );
}
