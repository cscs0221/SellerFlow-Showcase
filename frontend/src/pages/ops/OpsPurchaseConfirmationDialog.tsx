import { Alert, Modal } from 'antd';
import { ApiError, isMockMode } from '../../api/client';
import { procurementApi } from '../../api/opsProcurement';
import type { ConfirmPlanResult, PurchasePlanVersion, ReplenishmentAlert } from '../../api/opsProcurementTypes';
import { QuotedPlanLine } from './PurchasePlanMaterials';
import { PendingLogisticsWrite, useLogisticsWrite } from './LogisticsCommon';
import { describeProcurementError, formatMoney } from './procurementUtils';
import { formatDateTime, getRiskPresentation, getRiskTypeLabel } from './workbenchUtils';

interface ConfirmationInput {
  versionId: string;
  versionNo: number;
  reason?: string;
}

export function OpsPurchaseConfirmationDialog({
  token, scope, version, currentVersion, canConfirm, supportsConfirmation, blocker, sourceAlert, onClose, refresh, onConfirmed,
}: {
  token: string;
  scope: string;
  version?: PurchasePlanVersion;
  currentVersion?: PurchasePlanVersion | null;
  canConfirm: boolean;
  supportsConfirmation: boolean;
  blocker?: string | null;
  sourceAlert?: ReplenishmentAlert | null;
  onClose: () => void;
  refresh: () => Promise<boolean>;
  onConfirmed: (result: ConfirmPlanResult) => void | Promise<void>;
}) {
  const write = useLogisticsWrite<ConfirmationInput, ConfirmPlanResult>(scope, async (payload, key) => {
    const result = await procurementApi.confirmPlanVersion(token, payload.versionId, {
      expected_version_no: payload.versionNo, idempotency_key: key,
      ...(payload.reason ? { reason: payload.reason } : {}),
    });
    if (!result?.confirmation_id || !result.purchase_order_id || !result.execution_id || !result.status) {
      throw new ApiError(200, 'INVALID_RESPONSE', '接口未返回完整采购确认回执。');
    }
    return result;
  }, refresh, 'plan-confirm', describeProcurementError);

  const pending = supportsConfirmation ? write.pending : null;
  const active = canConfirm && version?.id === currentVersion?.id && version?.version_no === currentVersion?.version_no;

  async function submit() {
    if (!active || !version) return;
    const result = await write.submit({
      versionId: version.id, versionNo: version.version_no,
    });
    if (result) {
      close();
      await onConfirmed(result);
    }
  }

  function close() {
    write.setError('');
    onClose();
  }

  return <>
    {pending && <PendingLogisticsWrite busy={write.busy} checked={write.checked} check={write.check}
      title={`采购确认 v${pending.payload.versionNo} 待核对`}
      description="请先刷新核对采购方案和采购单。再次核对会使用原版本和原请求编号。"
      replay={async () => {
        const result = await write.replay();
        if (result) { close(); await onConfirmed(result); }
      }} />}
    <Modal open={Boolean(version) && !pending} title="核对采购方案"
      width={740} cancelText="返回" okText="确认并生成采购单" confirmLoading={write.busy}
      okButtonProps={{ disabled: !active }} cancelButtonProps={{ disabled: write.busy }}
      closable={!write.busy} keyboard={!write.busy} mask={{ closable: !write.busy }} destroyOnHidden
      onOk={() => void submit()} onCancel={close} footer={canConfirm ? undefined : (_, { CancelBtn }) => <CancelBtn />}>
      <div className="sf-purchase-dialog">
        {write.error && <Alert type="error" showIcon title={write.error} />}
        {canConfirm && !active && <Alert type="warning" showIcon title="方案版本或状态已变化，请重新打开核对。" />}
        {version && <>
          <dl className="sf-purchase-dialog-facts">
            <div><dt>方案版本</dt><dd>v{version.version_no}</dd></div>
            <div className="sf-purchase-dialog-total"><dt>确认金额</dt><dd>{formatMoney(version.total)}</dd></div>
            {sourceAlert && <div>
              <dt>补货风险</dt>
              <dd>{getRiskPresentation(sourceAlert.risk_level).label} · {getRiskTypeLabel(sourceAlert.risk_type)}</dd>
              {sourceAlert.data_as_of && <small>{formatDateTime(sourceAlert.data_as_of)}</small>}
            </div>}
          </dl>
          <div className="sf-plan-lines">
            {version.lines.map((line) => <QuotedPlanLine
              key={line.id ?? line.product_id + '_' + line.supplier_quote_id} line={line} />)}
          </div>
          {canConfirm
            ? <p className="sf-purchase-dialog-note">{isMockMode ? '确认后将生成模拟采购单。' : '确认后将按当前方案版本生成站内采购单，可在「采购单」中查看。'}</p>
            : <Alert type="info" showIcon title={blocker || '当前环境暂无法生成采购单'} />}
        </>}
      </div>
    </Modal>
  </>;
}
