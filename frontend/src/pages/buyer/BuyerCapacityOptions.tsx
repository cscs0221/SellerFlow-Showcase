import { Radio } from 'antd';
import type { ProductVariant } from '../../api/homeTypes';

export function BuyerCapacityOptions({ variants, value, onChange, disabled }: {
  variants?: ProductVariant[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  if (!variants?.length) return null;
  return <div className="row gap8 wrap">
    <span className="f12 dim">容量</span>
    <Radio.Group aria-label="容量" size="small" optionType="button" value={value}
      disabled={disabled} onChange={(event) => onChange(event.target.value)}
      options={variants.map((variant) => ({ value: variant.id, label: variant.capacity_ml + ' mL' }))} />
  </div>;
}
