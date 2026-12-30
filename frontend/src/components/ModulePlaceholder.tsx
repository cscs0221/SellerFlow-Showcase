import { ArrowLeftOutlined, FilterOutlined } from '@ant-design/icons';
import { Link, useSearchParams } from 'react-router-dom';
import { PageContainer } from './PageContainer';
import { StateFeedback } from './StateFeedback';

export function ModulePlaceholder({
  portal,
  title,
  description,
  backPath,
  backLabel,
}: {
  portal: 'buyer' | 'employee';
  title: string;
  description: string;
  backPath: string;
  backLabel: string;
}) {
  const [searchParams] = useSearchParams();
  const queryEntries = Array.from(searchParams.entries());

  return (
    <PageContainer title={title} description={description}>
      {queryEntries.length > 0 ? (
        <div className="alert neutral sf-page-note">
          <FilterOutlined />
          <div>
            <b>已带入入口筛选条件</b>
            <div className="sf-page-note-desc">
              目标业务页接入后，将按以下条件加载列表或详情；当前占位页仅验证参数传递。
            </div>
            <div className="sf-query-tags">
              {queryEntries.map(([key, value]) => (
                <span className="sf-query-code" key={`${key}-${value}`}>
                  {key}: {value}
                </span>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      <div className="alert info sf-page-note">
        <div>
          <b>本页面为受保护路由容器</b>
          <div className="sf-page-note-desc">
            身份、固定角色与店铺范围由服务端认证上下文校验；菜单隐藏不作为权限控制。业务数据接入后将在本容器内展示。
          </div>
        </div>
      </div>

      <div className="card">
        <StateFeedback
          kind="empty"
          title="页面容器已就绪，业务功能待接入"
          description={
            portal === 'employee'
              ? '运营端业务接口尚未接入，本页不展示虚构的库存、订单、采购或售后数据。'
              : '买家端商城接口尚未接入，本页不展示虚构的商品、订单、售后或消息数据。'
          }
          action={
            <Link className="btn" to={backPath}>
              <ArrowLeftOutlined />
              {backLabel}
            </Link>
          }
        />
      </div>
    </PageContainer>
  );
}
