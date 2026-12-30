import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthContext';
import {
  OpsIndexRedirect,
  PublicBuyerOnly,
  PublicEmployeeOnly,
  RequireBuyer,
  RequireEmployeeApp,
  RequireEmployeeAuth,
  RequireOpsRoleAccess,
  RootRedirect,
} from './auth/guards';
import { AccessDenied } from './components/AccessDenied';
import { AppLoading } from './components/AppLoading';

const BuyerLayout = lazy(() => import('./layouts/BuyerLayout').then((module) => ({ default: module.BuyerLayout })));
const OpsLayout = lazy(() => import('./layouts/OpsLayout').then((module) => ({ default: module.OpsLayout })));
const BuyerAccountPage = lazy(() => import('./pages/buyer/BuyerAccountPage').then((module) => ({ default: module.BuyerAccountPage })));
const BuyerOrdersPage = lazy(() => import('./pages/buyer/BuyerOrdersPage').then((module) => ({ default: module.BuyerOrdersPage })));
const BuyerOrderDetailPage = lazy(() => import('./pages/buyer/BuyerOrderDetailPage').then((module) => ({ default: module.BuyerOrderDetailPage })));
const BuyerCasesPage = lazy(() => import('./pages/buyer/BuyerCasesPage').then((module) => ({ default: module.BuyerCasesPage })));
const BuyerCaseDetailPage = lazy(() => import('./pages/buyer/BuyerCaseDetailPage').then((module) => ({ default: module.BuyerCaseDetailPage })));
const BuyerCaseApplyPage = lazy(() => import('./pages/buyer/BuyerCaseApplyPage').then((module) => ({ default: module.BuyerCaseApplyPage })));
const BuyerConversationsPage = lazy(() => import('./pages/buyer/BuyerConversationsPage').then((module) => ({ default: module.BuyerConversationsPage })));
const BuyerStorePage = lazy(() => import('./pages/buyer/BuyerStorePage').then((module) => ({ default: module.BuyerStorePage })));
const BuyerHomePage = lazy(() => import('./pages/buyer/BuyerHomePage').then((module) => ({ default: module.BuyerHomePage })));
const BuyerCartPage = lazy(() => import('./pages/buyer/BuyerCartPage').then((module) => ({ default: module.BuyerCartPage })));
const BuyerProductPage = lazy(() => import('./pages/buyer/BuyerProductPage').then((module) => ({ default: module.BuyerProductPage })));
const BuyerSearchPage = lazy(() => import('./pages/buyer/BuyerSearchPage').then((module) => ({ default: module.BuyerSearchPage })));
const BuyerLoginPage = lazy(() => import('./pages/auth/BuyerLoginPage').then((module) => ({ default: module.BuyerLoginPage })));
const BuyerRegisterPage = lazy(() => import('./pages/auth/BuyerRegisterPage').then((module) => ({ default: module.BuyerRegisterPage })));
const ChangePasswordPage = lazy(() => import('./pages/auth/ChangePasswordPage').then((module) => ({ default: module.ChangePasswordPage })));
const EmployeeLoginPage = lazy(() => import('./pages/auth/EmployeeLoginPage').then((module) => ({ default: module.EmployeeLoginPage })));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage').then((module) => ({ default: module.NotFoundPage })));
const OpsAfterSalesWorkbenchPage = lazy(() => import('./pages/ops/OpsAfterSalesWorkbenchPage').then((module) => ({ default: module.OpsAfterSalesWorkbenchPage })));
const OpsAfterSalesWorkbenchDetailPage = lazy(() => import('./pages/ops/OpsAfterSalesWorkbenchDetailPage').then((module) => ({ default: module.OpsAfterSalesWorkbenchDetailPage })));
const OpsAfterSalesConfirmationDetailPage = lazy(() => import('./pages/ops/OpsAfterSalesConfirmationDetailPage').then((module) => ({ default: module.OpsAfterSalesConfirmationDetailPage })));
const OpsAgentPage = lazy(() => import('./pages/ops/OpsAgentPage').then((module) => ({ default: module.OpsAgentPage })));
const OpsGovernancePage = lazy(() => import('./pages/ops/OpsGovernancePage').then((module) => ({ default: module.OpsGovernancePage })));
const LegacyKnowledgeRedirect = lazy(() => import('./pages/ops/OpsSectionNavigation').then((module) => ({ default: module.LegacyKnowledgeRedirect })));
const LegacyOpsSectionRedirect = lazy(() => import('./pages/ops/OpsSectionNavigation').then((module) => ({ default: module.LegacyOpsSectionRedirect })));
const OpsInventoryWorkspace = lazy(() => import('./pages/ops/OpsSectionNavigation').then((module) => ({ default: module.OpsInventoryWorkspace })));
const OpsPurchaseWorkspace = lazy(() => import('./pages/ops/OpsSectionNavigation').then((module) => ({ default: module.OpsPurchaseWorkspace })));
const OpsManagementAdvicePage = lazy(() => import('./pages/ops/OpsManagementAdvicePage').then((module) => ({ default: module.OpsManagementAdvicePage })));
const OpsPurchaseConfirmationDetailPage = lazy(() => import('./pages/ops/OpsPurchaseConfirmationDetailPage').then((module) => ({ default: module.OpsPurchaseConfirmationDetailPage })));
const OpsPurchaseDetailPage = lazy(() => import('./pages/ops/OpsPurchaseDetailPage').then((module) => ({ default: module.OpsPurchaseDetailPage })));
const OpsPurchaseOrderDetailPage = lazy(() => import('./pages/ops/OpsPurchaseOrderDetailPage').then((module) => ({ default: module.OpsPurchaseOrderDetailPage })));
const OpsSecurityPage = lazy(() => import('./pages/ops/OpsSecurityPage').then((module) => ({ default: module.OpsSecurityPage })));
const OpsStaffPage = lazy(() => import('./pages/ops/OpsStaffPage').then((module) => ({ default: module.OpsStaffPage })));
const OpsLogisticsPage = lazy(() => import('./pages/ops/OpsLogisticsPage').then((module) => ({ default: module.OpsLogisticsPage })));
const OpsShipmentCreatePage = lazy(() => import('./pages/ops/OpsShipmentCreatePage').then((module) => ({ default: module.OpsShipmentCreatePage })));
const OpsShipmentDetailPage = lazy(() => import('./pages/ops/OpsShipmentDetailPage').then((module) => ({ default: module.OpsShipmentDetailPage })));
const OpsPurchaseReceiptsPage = lazy(() => import('./pages/ops/OpsPurchaseReceiptsPage').then((module) => ({ default: module.OpsPurchaseReceiptsPage })));
const OpsStoresPage = lazy(() => import('./pages/ops/OpsStoresPage').then((module) => ({ default: module.OpsStoresPage })));
const LegacyProductContentRedirect = lazy(() => import('./pages/ops/OpsProductContentPage').then((module) => ({ default: module.LegacyProductContentRedirect })));
const OpsProductContentPage = lazy(() => import('./pages/ops/OpsProductContentPage').then((module) => ({ default: module.OpsProductContentPage })));
const OpsServicePage = lazy(() => import('./pages/ops/OpsServicePage').then((module) => ({ default: module.OpsServicePage })));
const OpsStoreSettingsPage = lazy(() => import('./pages/ops/OpsStoreSettingsPage').then((module) => ({ default: module.OpsStoreSettingsPage })));
const LegacyWorkbenchAlertsRedirect = lazy(() => import('./pages/ops/OpsWorkbenchPage').then((module) => ({ default: module.LegacyWorkbenchAlertsRedirect })));
const LegacyWorkbenchConfirmationsRedirect = lazy(() => import('./pages/ops/OpsWorkbenchPage').then((module) => ({ default: module.LegacyWorkbenchConfirmationsRedirect })));
const OpsWorkbenchPage = lazy(() => import('./pages/ops/OpsWorkbenchPage').then((module) => ({ default: module.OpsWorkbenchPage })));

export default function App() {
  const { restoring } = useAuth();

  if (restoring) return <AppLoading text="正在恢复登录状态…" />;

  return (
    <Suspense fallback={<AppLoading text="正在加载页面…" />}>
      <Routes>
        <Route path="/" element={<RootRedirect />} />
        <Route path="/login" element={<Navigate to="/buyer/login" replace />} />

        <Route element={<PublicBuyerOnly />}>
          <Route path="/buyer/login" element={<BuyerLoginPage />} />
          <Route path="/buyer/register" element={<BuyerRegisterPage />} />
        </Route>

        <Route element={<RequireBuyer />}>
          <Route path="/buyer" element={<BuyerLayout />}>
            <Route index element={<Navigate to="/buyer/home" replace />} />
            <Route path="home" element={<BuyerHomePage />} />
            <Route path="account" element={<BuyerAccountPage />} />
            <Route path="search" element={<BuyerSearchPage />} />
            <Route
              path="products/:productId"
              element={<BuyerProductPage />}
            />
            <Route path="products/family/:familySlug" element={<BuyerProductPage />} />
            <Route path="ai-guide" element={<BuyerConversationsPage type="ai_shopping" />} />
            <Route path="ai-guide/:conversationId" element={<BuyerConversationsPage type="ai_shopping" />} />
            <Route path="stores/:storeId" element={<BuyerStorePage />} />
            <Route path="cart" element={<BuyerCartPage />} />
            <Route path="orders" element={<BuyerOrdersPage />} />
            <Route path="orders/:orderId" element={<BuyerOrderDetailPage />} />
            <Route path="orders/:orderId/after-sales" element={<BuyerCaseApplyPage />} />
            <Route path="after-sales" element={<BuyerCasesPage />} />
            <Route path="after-sales/:ticketId" element={<BuyerCaseDetailPage />} />
            <Route path="messages" element={<BuyerConversationsPage type="store_consultation" />} />
            <Route path="messages/:conversationId" element={<BuyerConversationsPage type="store_consultation" />} />
          </Route>
        </Route>

        <Route element={<PublicEmployeeOnly />}>
          <Route path="/ops/login" element={<EmployeeLoginPage />} />
        </Route>

        <Route element={<RequireEmployeeAuth />}>
          <Route path="/ops/change-password" element={<ChangePasswordPage />} />
        </Route>

        <Route element={<RequireEmployeeApp />}>
          <Route path="/ops" element={<OpsLayout />}>
            <Route index element={<OpsIndexRedirect />} />
            <Route path="stores" element={<OpsStoresPage />} />
            <Route path="forbidden" element={<AccessDenied />} />

            <Route element={<RequireOpsRoleAccess />}>
              <Route path="knowledge" element={<LegacyKnowledgeRedirect />} />
              <Route path="settings" element={<OpsStoreSettingsPage />} />
            </Route>

            <Route
              element={<RequireOpsRoleAccess role="operations" />}
            >
              <Route path="workbench" element={<OpsWorkbenchPage />} />
              <Route path="notifications" element={<LegacyWorkbenchAlertsRedirect />} />
              <Route path="confirmations" element={<LegacyWorkbenchConfirmationsRedirect />} />
              <Route
                path="confirmations/purchase/:planId"
                element={<OpsPurchaseConfirmationDetailPage />}
              />
              <Route
                path="confirmations/after-sales/:ticketId"
                element={<OpsAfterSalesConfirmationDetailPage />}
              />
              <Route path="products" element={<OpsProductContentPage />} />
              <Route path="content" element={<LegacyProductContentRedirect />} />
              <Route path="inventory" element={<OpsInventoryWorkspace />} />
              <Route path="replenishment" element={<LegacyOpsSectionRedirect pathname="/ops/inventory" tab="alerts" />} />
              <Route path="purchase" element={<OpsPurchaseWorkspace />} />
              <Route path="purchase/:planId" element={<OpsPurchaseDetailPage />} />
              <Route
                path="purchase-orders"
                element={<LegacyOpsSectionRedirect pathname="/ops/purchase" tab="orders" />}
              />
              <Route
                path="purchase-orders/:orderId"
                element={<OpsPurchaseOrderDetailPage />}
              />
              <Route path="agent" element={<OpsAgentPage />} />
              <Route path="logistics" element={<OpsLogisticsPage />} />
              <Route path="logistics/new" element={<OpsShipmentCreatePage />} />
              <Route path="logistics/:shipmentId" element={<OpsShipmentDetailPage />} />
              <Route path="purchase-orders/:orderId/receipts" element={<OpsPurchaseReceiptsPage />} />
              <Route path="service" element={<OpsServicePage />} />
              <Route path="service/:ticketId" element={<OpsServicePage />} />
              <Route path="after-sales" element={<OpsAfterSalesWorkbenchPage />} />
              <Route path="after-sales/:ticketId" element={<OpsAfterSalesWorkbenchDetailPage />} />
            </Route>

            <Route
              element={<RequireOpsRoleAccess role="store_admin" />}
            >
              <Route path="governance" element={<OpsGovernancePage />} />
              <Route path="governance/security" element={<OpsSecurityPage />} />
              <Route path="governance/advice" element={<OpsManagementAdvicePage />} />
              <Route path="staff" element={<OpsStaffPage />} />
            </Route>
          </Route>
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );
}
