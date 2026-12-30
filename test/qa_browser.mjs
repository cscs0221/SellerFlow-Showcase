import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const directory = process.env.QA_ARTIFACTS;
const fixture = JSON.parse(await readFile(directory + '/browser-input.json', 'utf8'));
const results = [];
const browserErrors = [];
const requests = [];

async function until(check, label, limit = 12500) {
  const start = Date.now();
  do {
    if (await check().catch(() => false)) return;
    await sleep(120);
  } while (Date.now() - start < limit);
  throw new Error('未观察到预期结果 ' + label);
}

async function runBrowser(mode, port, checks) {
  const base = 'http://127.0.0.1:' + port;
  const profile = directory + '/chrome-' + mode;
  await mkdir(profile);
  const chrome = spawn(process.env.SELLERFLOW_QA_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless', '--disable-background-networking', '--no-first-run', '--no-default-browser-check',
     '--disable-sync', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'],
    { stdio: 'ignore' });
  let socket;
  try {
    let debugPort;
    await until(async () => {
      [debugPort] = (await readFile(profile + '/DevToolsActivePort', 'utf8')).split('\n');
      return !!debugPort;
    }, mode + ' Chrome ready');
    const tabs = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
    socket = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    let sequence = 0;
    const pending = new Map();
    socket.addEventListener('message', ({ data }) => {
      const event = JSON.parse(data);
      if (event.method === 'Runtime.exceptionThrown') browserErrors.push({ mode, error: event.params.exceptionDetails.text });
      if (event.method === 'Network.responseReceived' && event.params.response.url.startsWith(base + '/api/v1/')) {
        requests.push({ mode, path: new URL(event.params.response.url).pathname, status: event.params.response.status });
      }
      const handler = pending.get(event.id);
      if (!handler) return;
      pending.delete(event.id);
      if (event.error) handler.reject(new Error(event.error.message));
      else handler.resolve(event.result);
    });
    function command(method, params = {}) {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('浏览器命令超时 ' + method));
        }, 8000);
        pending.set(id, {
          resolve: (result) => { clearTimeout(timer); resolve(result); },
          reject: (error) => { clearTimeout(timer); reject(error); },
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
    async function evalInPage(fn, ...args) {
      const response = await command('Runtime.evaluate', {
        expression: '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')',
        returnByValue: true, awaitPromise: true,
      });
      if (response.exceptionDetails) throw new Error('Browser expression failed');
      return response.result.value;
    }
    await command('Network.enable');
    await command('Runtime.enable');

    const route = (path) => until(() => evalInPage((p) => location.pathname === p, path), path);
    const text = (word) => until(() => evalInPage((s) => document.body.innerText.includes(s), word), word);
    const navigate = (path) => command('Page.navigate', { url: base + path });
    const has = (css) => until(() => evalInPage((selector) => !!document.querySelector(selector), css), css);
    const click = (label, css = 'button, a') => until(() => evalInPage((selector, value) => {
      const control = [...document.querySelectorAll(selector)].find((el) =>
        el.innerText.trim() === value && !el.disabled && el.getBoundingClientRect().height > 0);
      if (!control) return false;
      control.click();
      return true;
    }, css, label), label);
    const input = async (selector, value) => {
      await has(selector);
      await evalInPage((css, next) => {
        const control = document.querySelector(css);
        const proto = control instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(control, next);
        control.dispatchEvent(new Event('input', { bubbles: true }));
        control.dispatchEvent(new Event('change', { bubbles: true }));
      }, selector, value);
    };
    const submit = () => until(() => evalInPage(() => {
      const button = document.querySelector('form button[type="submit"]');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    }), '提交表单');
    const login = async (account, password = fixture.password) => {
      await input('form #account', account);
      await input('form #password', password);
      await submit();
    };
    const expectResponse = (path, status) => until(async () =>
      requests.some((row) => row.mode === mode && row.path === '/api/v1/' + path && row.status === status), path + ' ' + status);
    const test = async (id, operation) => {
      try {
        await operation();
        results.push({ mode, id, result: 'PASS' });
        console.log(mode, id, 'PASS');
      } catch (error) {
        results.push({ mode, id, result: 'FAIL', reason: error.message });
        console.log(mode, id, 'FAIL', error.message);
      }
    };
    await checks({ route, text, navigate, click, input, submit, login, test, expectResponse, command, evalInPage });
  } finally {
    socket?.close();
    const exited = new Promise((resolve) => chrome.once('exit', resolve));
    if (chrome.exitCode === null) chrome.kill('SIGTERM');
    await Promise.race([exited, sleep(3500)]);
    if (chrome.exitCode === null && !chrome.signalCode) chrome.kill('SIGKILL');
  }
}

await runBrowser('real', Number(process.env.QA_REAL_PORT), async (ui) => {
  async function enterShippingAddress(country, fields) {
    await ui.evalInPage(() => {
      const selector = document.querySelector('.sf-delivery-form .ant-select');
      selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    await ui.click(country, '.ant-select-item-option-content');
    for (const [name, value] of Object.entries(fields)) await ui.input('.sf-delivery-form #' + name, value);
    await ui.click('保存并使用', '.ant-modal button');
    await ui.expectResponse('buyer/shipping-addresses', 201);
  }

  await ui.test('BR-01', async () => {
    await ui.navigate('/buyer/register');
    await ui.input('#username', fixture.buyer);
    await ui.input('#email', fixture.buyer + '@example.invalid');
    const registrations = () => requests.filter((row) =>
      row.mode === 'real' && row.path === '/api/v1/buyer/auth/register');
    for (const [invalid, message] of [
      ['Ab1cde😀', '密码需为 8—20 个字符'],
      ['Ab1cdef\u0085', '密码不能包含空白字符'],
    ]) {
      await ui.input('#password', invalid);
      await ui.input('#confirmPassword', invalid);
      await ui.submit();
      await ui.text(message);
      assert.equal(registrations().length, 0, '本地拦截不发送注册请求');
    }
    const password = 'Ab1' + '😀'.repeat(17);
    await ui.input('#password', password);
    await ui.input('#confirmPassword', password);
    await ui.submit();
    await ui.expectResponse('buyer/auth/register', 201);
    await ui.route('/buyer/login');
    await ui.login(fixture.buyer, password);
    await ui.expectResponse('buyer/auth/login', 200);
    await ui.route('/buyer/home');
    for (const [path, api, message] of [
      ['/buyer/orders', 'buyer/orders', '暂无订单'],
      ['/buyer/after-sales', 'buyer/after-sales', '暂无售后记录'],
      ['/buyer/messages', 'buyer/conversations', '暂无店铺咨询'],
      ['/buyer/ai-guide', 'buyer/conversations', '暂无导购历史'],
    ]) {
      await ui.navigate(path);
      await ui.expectResponse(api, 200);
      await ui.text(message);
    }
    await ui.navigate('/buyer/account');
    await ui.route('/buyer/account');
    await ui.expectResponse('buyer/me', 200);
    await ui.text('账号信息');
    await ui.command('Network.setBlockedURLs', { urls: ['http://127.0.0.1:' + process.env.QA_REAL_PORT + '/api/v1/buyer/auth/logout'] });
    await ui.click('退出登录', '.sf-account-grid button');
    await ui.text('退出未完成，当前登录状态可能仍然有效，请稍后重试');
    await ui.route('/buyer/account');
    await ui.command('Network.setBlockedURLs', { urls: [] });
    await ui.click('退出登录', '.sf-account-grid button');
    await ui.expectResponse('buyer/auth/logout', 200);
    await ui.route('/buyer/login');
  });
  await ui.test('BR-02', async () => {
    await ui.navigate('/ops/login');
    await ui.login(fixture.first);
    await ui.route('/ops/change-password');
    await ui.text('当前临时密码');
    const fill = async () => {
      await ui.input('#oldPassword', 'Incorrect123456');
      await ui.input('#newPassword', 'Changed123456');
      await ui.input('#confirmPassword', 'Changed123456');
      await ui.submit();
    };
    await fill();
    await ui.expectResponse('employee/me/password', 401);
    await ui.text('当前密码不正确');
    await ui.route('/ops/change-password');
    const expiry = spawnSync(process.env.QA_PYTHON, [new URL('./qa_browser_fixture.py', import.meta.url).pathname, 'expire'], { stdio: 'ignore' });
    assert.equal(expiry.status, 0, '测试会话改为过期');
    await fill();
    await ui.route('/ops/login');
    await ui.text('登录已过期');
  });
  await ui.test('BR-03', async () => {
    await ui.navigate('/ops/login');
    await ui.login(fixture.ops);
    await ui.route('/ops/stores');
    for (const shop of fixture.stores) await ui.text(shop);
    const clippedLogos = await ui.evalInPage(() => [...document.querySelectorAll('.sf-store-logo')]
      .every(icon => icon.textContent.trim() === '' && icon.querySelector('[aria-label="shop"]')));
    assert.ok(clippedLogos, '店铺标识不渲染长店铺编号');

    await ui.evalInPage((shop) => {
      const card = [...document.querySelectorAll('.sf-store-card')].find((element) => element.innerText.includes(shop));
      [...card.querySelectorAll('button')].find((button) => button.innerText.trim() === '进入店铺').click();
    }, fixture.stores[1]);
    await ui.expectResponse('employee/session/store', 200);
    await ui.route('/ops/workbench');
    await ui.expectResponse('ops/workbench', 200);
    await ui.expectResponse('ops/daily-sales', 200);
    await ui.text(fixture.stores[1]);
    await ui.text('最近 7 天暂无销量记录');
    await ui.text('当前没有待处理事项');
    await ui.text('当前店铺暂无自动库存扫描记录');
  });
  await ui.test('BR-08', async () => {
    for (const [path, api, visible] of [
      ['/ops/products', 'ops/products', '300W 折叠便携太阳能包'],
      ['/ops/inventory', 'ops/fba-inventory', '300W 折叠便携太阳能包'],
      ['/ops/purchase', 'ops/purchase-plans', '暂无补货方案'],
      ['/ops/purchase-orders', 'ops/purchase-orders', '暂无采购单'],
      ['/ops/logistics', 'ops/shipments', '当前店铺暂无货件'],
    ]) {
      await ui.navigate(path);
      await ui.route(path);
      await ui.expectResponse(api, 200);
      await ui.text(visible);
      assert.ok(await ui.evalInPage(() => !document.body.innerText.includes('加载失败')));
      if (path === '/ops/inventory') {
        await ui.evalInPage(() => [...document.querySelectorAll('tbody tr')]
          .find((row) => row.innerText.includes('SF-DEMO-SP300P')).querySelector('button').click());
        await ui.text('补货所需数据');
        await ui.text('DEMO · 9 件');
        await ui.text('暂无销量记录');
        await ui.text('暂无规则');
        await ui.text('暂无补货计算记录');
      }
    }
  });
  await ui.test('BR-13', async () => {
    const archived = spawnSync(process.env.QA_PYTHON, [
      new URL('./qa_browser_fixture.py', import.meta.url).pathname, 'archive',
    ], { encoding: 'utf8' });
    assert.equal(archived.status, 0, archived.stderr);
    for (const path of ['/ops/products', '/ops/inventory']) {
      await ui.navigate(path);
      await ui.text('480 mL 通勤保温杯');
      assert.ok(await ui.evalInPage(() => !document.body.innerText.includes('SF-DEMO-SP300P')));
    }
    await ui.navigate('/ops/agent');
    await ui.text('想查哪项采购数据？');
    await ui.input('textarea[aria-label="采购问题"]', '查一下 SF-DEMO-VK480 的库存');
    await ui.click('发送', '.sf-agent-compose button');
    await ui.text('演示可履约库存 160 件');
    await ui.text('采购查询');
    assert.ok(await ui.evalInPage(() => !!document.querySelector('[aria-label="采购数据来源"] a')));
    await ui.navigate('/ops/agent');
    await ui.text('演示可履约库存 160 件');
  });
  await ui.test('BR-15', async () => {
    await ui.navigate('/ops/products');
    await ui.click('上架新品', 'button');
    await ui.text('商品名称');
    await ui.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: false });
    await until(() => ui.evalInPage(() => {
      const picker = document.querySelector('.sf-catalog-image-picker');
      const native = picker?.querySelector('input[type="file"]');
      return innerWidth === 390 && native && getComputedStyle(native).display === 'none' &&
        picker.querySelectorAll('button').length === 1 && picker.scrollWidth <= picker.clientWidth;
    }), '窄屏上传区只显示自定义按钮且不溢出');
    await ui.command('Emulation.clearDeviceMetricsOverride');
    await ui.input('.ant-modal #title', '浏览器验收陶瓷杯');
    await ui.input('.ant-modal #internal_sku', 'QA-BROWSER-CERAMIC');
    await ui.evalInPage(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 8;
      const data = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      const files = new DataTransfer();
      files.items.add(new File([data], 'catalog-qa.png', { type: 'image/png' }));
      const input = document.querySelector('.ant-modal input[type="file"]');
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await ui.text('catalog-qa.png');
    await ui.text('AI 帮写');
    await ui.text('AI 润色');
    await ui.evalInPage(() => document.querySelector('.ant-modal .ant-select').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    await until(() => ui.evalInPage(() => {
      const choice = document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option');
      if (!choice) return false;
      choice.click();
      return true;
    }), '选择商品类目');
    await ui.evalInPage(() => document.querySelector('.ant-modal #price_amount').focus());
    await ui.command('Input.insertText', { text: '18.50' });
    await ui.click('确认上架', '.ant-modal button');
    await ui.expectResponse('ops/products', 201);
    await ui.text('浏览器验收陶瓷杯');
    await until(() => ui.evalInPage(() => {
      const image = document.querySelector('.sf-catalog-list img');
      return image?.naturalWidth && image.src.includes('/api/v1/product-images/');
    }), '商品列表显示上传图片');
    assert.ok(await ui.evalInPage(() => {
      const [view, status] = document.querySelector('.sf-catalog-list .sf-catalog-actions').children;
      return view.classList.contains('btn') && view.getBoundingClientRect().height === status.getBoundingClientRect().height;
    }), '商品列表查看资料与下架按钮等高');
    await ui.evalInPage(() => document.querySelector('.sf-catalog-list a[aria-label^="查看商品资料"]').click());
    await ui.click('编辑资料', '.ant-drawer button');
    await ui.text('更换图片');
    assert.ok(await ui.evalInPage(() => {
      const picker = document.querySelector('.ant-modal .sf-catalog-image-picker');
      return picker.querySelector('.sf-catalog-image-preview img') &&
        getComputedStyle(picker.querySelector('input[type="file"]')).display === 'none';
    }), '编辑商品时保留图片预览并隐藏原生控件');
    await ui.input('.ant-modal textarea#description', '验收用描述，适合日常饮水。');
    await ui.click('保存资料', '.ant-modal button');
    await ui.text('验收用描述，适合日常饮水。');
    await ui.evalInPage(() => document.querySelector('.ant-drawer-close').click());
    await ui.click('下架', '.sf-catalog-list button');
    await ui.click('确认下架', '.ant-modal button');
    await until(() => ui.evalInPage(() => document.querySelector('.sf-catalog-list')?.innerText.includes('已下架')), '新商品已下架');
    await ui.navigate('/ops/inventory');
    await ui.text('480 mL 通勤保温杯');
    assert.ok(await ui.evalInPage(() => {
      const actions = document.querySelector('.sf-page-container .page-actions');
      const [scan, reload] = actions.querySelectorAll('button');
      const bounds = scan.getBoundingClientRect();
      const other = reload.getBoundingClientRect();
      return !actions.querySelector('a[href="/ops/logistics"]') &&
        bounds.width === other.width && bounds.height === other.height;
    }), '库存页扫描和刷新等宽等高，页头移除头程物流');
    await ui.evalInPage(() => [...document.querySelectorAll('tbody tr')]
      .find((row) => row.innerText.includes('SF-DEMO-VK480')).querySelector('button').click());
    await ui.click('扫描此商品', '.ant-drawer button');
    await ui.expectResponse('ops/replenishment/scan', 200);
    await ui.text('扫描完成');
    await ui.click('关闭', '.ant-modal-footer button');
    await ui.text('数据不足，暂无法计算补货量');
    await ui.click('录入国内库存', '.ant-drawer button');
    await ui.text('实际在库数量');
    await ui.text('已占用数量');
    await ui.input('.ant-modal input#onHand', '100');
    await ui.input('.ant-modal input#reserved', '5');
    await ui.input('.ant-modal textarea#reason', '核实国内在库和预计可售日期');
    await ui.evalInPage(() => document.querySelector('.ant-modal input#arrival').click());
    await until(() => ui.evalInPage(() => {
      const today = document.querySelector('.ant-picker-dropdown:not(.ant-picker-dropdown-hidden) .ant-picker-cell-today .ant-picker-cell-inner');
      if (!today) return false;
      today.click();
      return true;
    }), '录入国内库存的预计可售日期');
    const eta = await ui.evalInPage(() => document.querySelector('.ant-modal input#arrival').value);
    await ui.click('保存', '.ant-modal-footer button');
    await ui.text('补货数据已保存并重新计算');
    await ui.text('预计海外可售 ' + eta);
    await ui.click('录入国内库存', '.ant-drawer button');
    await until(() => ui.evalInPage((expected) =>
      document.querySelector('.ant-modal input#arrival')?.value === expected, eta), '重新打开时回填已保存日期');
    await ui.click('取消', '.ant-modal-footer button');
    await ui.click('补录销量', '.ant-drawer button');
    await ui.text('补录近 7 天销量');
    await ui.click('取消', '.ant-modal-footer button');
  });
  await ui.test('BR-04', async () => {
    await ui.evalInPage(() => localStorage.clear());
    await ui.navigate('/ops/login');
    await ui.login(fixture.admin);
    await ui.route('/ops/governance');
    await ui.expectResponse('ops/analytics', 200);
    await ui.text('本店运营人员');
    await ui.text(fixture.ops);
    await ui.text('负责店铺');
    assert.ok(await ui.evalInPage(() => !document.querySelector('.sf-governance-grid')));
    await ui.click('近 30 天', '.sf-shop-monitor .ant-segmented-item-label');
    await until(() => ui.evalInPage(() => performance.getEntriesByType('resource').some(({ name }) => {
      const url = new URL(name);
      return url.pathname === '/api/v1/ops/analytics' && url.searchParams.get('range') === '30d';
    })), '经营监控近 30 天查询');
    await ui.navigate('/ops/workbench');
    await ui.route('/ops/workbench');
    await ui.text('你没有该页面的访问权限');
  });
  await ui.test('BR-05', async () => {
    await ui.navigate('/ops/staff');
    await ui.text('本店员工');
    await ui.expectResponse('ops/employees', 200);
    await ui.click('创建员工', 'button');
    await ui.input('.ant-modal #display_name', '浏览器验收员工');
    await ui.input('.ant-modal #username', fixture.buyer.replace('_buyer', '_staff'));
    await ui.input('.ant-modal #email', fixture.buyer + '@example.invalid');
    await ui.input('.ant-modal #initial_password', fixture.password);
    await ui.evalInPage(() => document.querySelector('.ant-modal-footer .ant-btn-primary').click());
    await ui.text('浏览器验收员工');
    const target = await ui.evalInPage(() => {
      const row = [...document.querySelectorAll('tbody tr')].find(item => item.innerText.includes('浏览器验收员工'));
      row.querySelector('button.ant-btn-link').click();
      return row.getAttribute('data-row-key');
    });
    await ui.expectResponse('ops/employees/' + target + '/handover-items', 200);
    await ui.text('该员工没有需要交接的本店待办。');
    await ui.evalInPage(() => document.querySelector('.ant-modal-footer .ant-btn-primary').click());
    await ui.text('授权已停用');
    await ui.navigate('/ops/governance/security');
    await ui.expectResponse('ops/security/events', 200);
    await ui.text('店铺授权停用');
    await ui.click('查看', 'tbody button');
    await ui.text('安全事件详情');
    await ui.text('记录来源');
    await ui.click('关闭', '.ant-modal-footer button');
  });
  await ui.test('BR-09', async () => {
    await ui.text('日期范围');
    const recentRange = () => until(() => ui.evalInPage(() => {
      const dateLabel = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
        .map((part) => String(part).padStart(2, '0')).join('-');
      const fields = [...document.querySelectorAll('.sf-security-dates input')];
      const today = new Date();
      const first = new Date(today);
      first.setDate(today.getDate() - 29);
      const events = performance.getEntriesByType('resource').map(({ name }) => new URL(name))
        .filter(({ pathname }) => pathname === '/api/v1/ops/security/events');
      const query = events.at(-1)?.searchParams;
      return fields[0]?.value === dateLabel(first) && fields[1]?.value === dateLabel(today)
        && dateLabel(new Date(query?.get('from') || '')) === dateLabel(first)
        && dateLabel(new Date(query?.get('to') || '')) === dateLabel(today);
    }), '查询最近 30 天安全事件');
    await recentRange();
    await ui.evalInPage(() => document.querySelector('.sf-security-dates .ant-picker-clear').click());
    await ui.evalInPage(() => {
      const input = document.querySelector('.sf-security-dates input');
      input.focus();
      input.click();
    });
    const pickToday = () => until(() => ui.evalInPage(() => {
      const day = document.querySelector('.ant-picker-dropdown:not(.ant-picker-dropdown-hidden) .ant-picker-cell-today.ant-picker-cell-in-view .ant-picker-cell-inner');
      if (!day?.getBoundingClientRect().height) return false;
      day.click();
      return true;
    }), '日历中选择今天');
    await pickToday();
    await pickToday();
    await ui.click('查询', '.sf-governance-filter-actions button');
    await until(() => ui.evalInPage(() => {
      const events = performance.getEntriesByType('resource').map(({ name }) => new URL(name))
        .filter(({ pathname }) => pathname === '/api/v1/ops/security/events');
      const query = events.at(-1)?.searchParams;
      const start = new Date(query?.get('from') || '');
      const end = new Date(query?.get('to') || '');
      return start.getDate() === end.getDate() && start.getHours() === 0 && end.getHours() === 23;
    }), '按选中日期范围查询安全事件');
    await ui.text('店铺授权停用');
    await ui.click('重置', '.sf-governance-filter-actions button');
    await recentRange();
  });
  await ui.test('BR-10', async () => {
    const entryLabel = '店铺授权停用';
    const toggle = () => until(() => ui.evalInPage((label) => {
      const row = [...document.querySelectorAll('tbody tr')].find((item) => item.innerText.includes(label));
      const checkbox = row?.querySelector('input[type="checkbox"]');
      if (!checkbox) return false;
      checkbox.click();
      return true;
    }, entryLabel), '勾选安全消息');
    const expectStatus = (expected) => until(() => ui.evalInPage((label, status) => {
      const row = [...document.querySelectorAll('tbody tr')].find((item) => item.innerText.includes(label));
      return !!row && [...row.querySelectorAll('td')].some((cell) => cell.innerText.trim() === status);
    }, entryLabel, expected), expected);
    await ui.evalInPage((label) => [...document.querySelectorAll('tbody tr')]
      .find((row) => row.innerText.includes(label)).querySelector('button').click(), entryLabel);
    await ui.text('安全事件详情');
    await ui.expectResponse('ops/security/inbox', 200);
    await ui.click('关闭', '.ant-modal-footer button');
    await expectStatus('已读');
    await toggle();
    await ui.click('标为未读');
    await expectStatus('未读');
    await toggle();
    await ui.click('删除所选');
    await ui.text('删除所选安全消息');
    await ui.click('删除', '.ant-modal-confirm button');
    await until(() => ui.evalInPage((label) => {
      const entries = [...document.querySelectorAll('tbody tr')];
      return entries.length > 0 && !entries.some((row) => row.innerText.includes(label));
    }, entryLabel), '已删除的消息从当前列表移除');
  });
  await ui.test('BR-16', async () => {
    await ui.navigate('/ops/settings');
    await ui.text('当前生效优惠券');
    assert.ok(await ui.evalInPage(() => !document.body.innerText.includes('运营参数')));
    await ui.click('售后政策', '[role="tab"]');
    await ui.click('使用示例', 'button');
    assert.equal(await ui.evalInPage(() => document.querySelector('#policy-after_sales_config_title')?.value), '杯壶商品售后政策');
    await ui.click('取消', '.ant-modal button');
    await ui.click('服务 SLA', '[role="tab"]');
    await ui.text('暂无生效服务 SLA');
    await ui.click('使用示例', 'button');
    assert.deepEqual(await ui.evalInPage(() => ['policy-sla_config_first_response_hours', 'policy-sla_config_resolution_hours']
      .map((id) => document.getElementById(id)?.value)), ['4', '48']);
    await ui.click('保存草稿', '.ant-modal button');
    await ui.expectResponse('ops/store-policies/sla/drafts', 201);
    await ui.click('发布', '.sf-settings-content table button');
    await ui.input('#policy-sla_reason', '启用服务时限');
    await ui.click('确认发布', '.ant-modal button');
    await ui.text('v1 · 生效中');
    await ui.text('首次响应时限');
    await ui.text('4 小时');
    assert.ok(await ui.evalInPage(() => !document.body.innerText.includes('规则服务接入后')));
    await ui.click('优惠规则', '[role="tab"]');
    await ui.click('新建优惠券', 'button');
    await ui.input('#policy-discount_config_name', '指定商品券');
    const openSelect = async (id) => {
      await until(() => ui.evalInPage((field) => {
        const node = document.getElementById(field)?.closest('.ant-select');
        if (!node) return false;
        node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        return true;
      }, id), id);
    };
    await openSelect('policy-discount_config_scope');
    await ui.click('指定商品', '.ant-select-item-option-content');
    await openSelect('policy-discount_config_product_ids');
    await until(() => ui.evalInPage(() => {
      const choice = document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option');
      if (!choice?.textContent.includes('SF-DEMO')) return false;
      choice.click();
      return true;
    }), '选择适用 SKU');
    await ui.evalInPage(() => document.querySelector('#policy-discount_config_value').focus());
    await ui.command('Input.insertText', { text: '2' });
    assert.ok(await ui.evalInPage(() => !document.querySelector('#policy-discount_reason')));
    await ui.click('保存草稿', '.ant-modal button');
    await ui.expectResponse('ops/store-policies/discount/drafts', 201);
    await ui.text('指定商品券');
  });
  await ui.test('BR-06', async () => {
    const origin = 'http://127.0.0.1:' + process.env.QA_REAL_PORT;
    const geolocation = { origin, permission: { name: 'geolocation' } };
    await ui.command('Browser.setPermission', { ...geolocation, setting: 'denied' });
    await ui.navigate('/buyer/login');
    await ui.login(fixture.buyer, 'Ab1' + '😀'.repeat(17));
    await ui.route('/buyer/home');
    await ui.text('加入购物车');
    await ui.navigate('/buyer/search?q=' + encodeURIComponent(fixture.stores[1]));
    await ui.text(fixture.stores[1]);
    await ui.command('Browser.setPermission', { ...geolocation, setting: 'granted' });
    await ui.command('Emulation.setGeolocationOverride', { latitude: 32.7767, longitude: -96.797, accuracy: 20 });
    await ui.navigate('/buyer/home');
    await ui.text('当前浏览地区 · 美国');
    await ui.navigate('/buyer/search?q=' + encodeURIComponent(fixture.stores[1]));
    await ui.text('没有匹配的商品');
    await ui.navigate('/buyer/home');
    await ui.text('当前浏览地区 · 美国');
    await ui.click('选择收货地址', '.sf-delivery-button');
    await ui.text('国家或地区');
    await enterShippingAddress('美国', {
      name: 'QA US Recipient', phone: '5550110', state: 'CA', city: 'Test',
      postal_code: '01010', line1: '10 Demo Road',
    });
    await ui.expectResponse('buyer/home', 200);
    await ui.text('加入购物车');
    const productTitle = await ui.evalInPage(() =>
      [...document.querySelectorAll('.sf-product-card')]
        .find(card => card.querySelector('button:not(:disabled)'))
        ?.querySelector('.prod-name')?.innerText.trim());
    assert.ok(productTitle, '商品卡片有可购买商品');
    await ui.click('加入购物车', '.sf-product-card .prod-foot button');
    await ui.expectResponse('buyer/cart/items', 200);
    await ui.text('已加入购物车');
    await ui.route('/buyer/home');
    await ui.navigate('/buyer/cart');
    await ui.expectResponse('buyer/cart', 200);
    await ui.text(productTitle);
    await ui.click('去结算', 'button');
    await ui.text('QA US Recipient');
    await ui.text('10 Demo Road');
    await ui.click('核对价格与优惠', '.ant-modal button');
    await ui.expectResponse('buyer/checkouts/preview', 200);
    await ui.click('创建模拟订单', '.ant-modal button');
    await ui.expectResponse('buyer/checkouts', 201);
    await ui.text('模拟订单已创建');
    const paymentButton = await ui.evalInPage(() => [...document.querySelectorAll('.ant-modal button')]
      .find(button => button.innerText.startsWith('模拟支付 '))?.innerText.trim());
    assert.ok(paymentButton, '支付按币种展示');
    await ui.click(paymentButton, '.ant-modal button');
    await ui.text('演示支付成功');
    await ui.click('查看我的订单', '.ant-modal a');
    await ui.route('/buyer/orders');
    await ui.text('已支付');
    await ui.navigate('/buyer/ai-guide');
    await ui.click('新建会话', 'button');
    await ui.expectResponse('buyer/conversations', 201);
    await ui.text('你仍可用商品名称或 SKU 下单。');
    await ui.navigate('/buyer/messages');
    await ui.text('暂无店铺咨询');
  });
  await ui.test('BR-07', async () => {
    const us = '/buyer/search?q=' + encodeURIComponent(fixture.stores[0]);
    const eu = '/buyer/search?q=' + encodeURIComponent(fixture.stores[1]);
    await ui.navigate(us);
    await ui.text('配送至 美国');
    await ui.text(fixture.stores[0]);
    assert.equal(await ui.evalInPage(() => !!document.querySelector('[aria-label="店铺"]')), false);
    await ui.click('配送至 美国 · Test', '.sf-delivery-button');
    await ui.click('新增地址', '.ant-modal button');
    await ui.text('国家或地区');
    await enterShippingAddress('德国', {
      name: 'QA EU Recipient', phone: '5550111', state: 'Berlin', city: 'Berlin',
      postal_code: '10115', line1: '11 Demo Road',
    });
    await ui.text('没有匹配的商品');
    await ui.navigate(eu);
    await ui.text('配送至 德国');
    await ui.text(fixture.stores[1]);
    await ui.navigate('/buyer/home');
    await ui.text('配送至 德国');
    await ui.text('加入购物车');
    assert.equal(await ui.evalInPage(() => !!document.querySelector('.sf-store-quick-links')), false);
    await ui.click('配送至 德国 · Berlin', '.sf-delivery-button');
    await ui.text('QA US Recipient');
    await ui.evalInPage(() => [...document.querySelectorAll('.sf-delivery-option')]
      .find(button => button.innerText.includes('QA US Recipient')).click());
    await ui.text('配送至 美国');
  });
  await ui.test('BR-11', async () => {
    await ui.navigate('/buyer/search?q=' + encodeURIComponent('通勤保温杯'));
    await ui.text('350 mL');
    await ui.text('480 mL');
    assert.equal(await ui.evalInPage(() => document.querySelectorAll('.sf-product-card').length), 1);
    await ui.click('350 mL', '.sf-product-card .ant-radio-button-wrapper');
    await ui.text('SF-DEMO-VK350');
    await ui.click('加入购物车', '.sf-product-card .prod-foot button');
    await ui.text('已加入购物车');
    await ui.click('480 mL', '.sf-product-card .ant-radio-button-wrapper');
    await ui.text('SF-DEMO-VK480');
    await ui.click('查看详情', '.sf-product-card .prod-foot a');
    await ui.route('/buyer/products/family/demo-cup-travel');
    await ui.text('SF-DEMO-VK480');
    await ui.click('加入购物车', 'button');
    await ui.text('已加入购物车');
    await ui.navigate('/buyer/cart');
    await ui.text('350 mL 通勤保温杯');
    await ui.text('480 mL 通勤保温杯');
  });
  await ui.test('BR-14', async () => {
    const input = '.sf-cart-quantity input[aria-label="350 mL 通勤保温杯 数量"]';
    const updates = () => requests.filter((request) => request.mode === 'real' && request.path.startsWith('/api/v1/buyer/cart/items/'));
    const before = updates().length;
    async function enterQuantity(quantity) {
      await until(() => ui.evalInPage((selector) => {
        const field = document.querySelector(selector);
        if (!field || field.disabled) return false;
        field.focus();
        field.select();
        return document.activeElement === field;
      }, input), '数量输入框获得焦点');
      await ui.command('Input.insertText', { text: quantity });
      await until(() => ui.evalInPage((selector, value) => document.querySelector(selector)?.value === value,
        input, quantity), '数量输入为 ' + quantity);
    }
    async function leaveQuantity() {
      await ui.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await ui.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await until(() => ui.evalInPage((selector) => document.activeElement !== document.querySelector(selector),
        input), '数量输入框失去焦点');
    }
    await enterQuantity('500');
    await leaveQuantity();
    await ui.text('库存不足，请调整数量');
    assert.equal(await ui.evalInPage((selector) => document.querySelector(selector)?.value, input), '500');
    assert.equal(updates()[before]?.status, 409);
    assert.ok(await ui.evalInPage(() => !document.querySelector('.sf-cart-shop').innerText.includes('144')));
    assert.ok(await ui.evalInPage(() => [...document.querySelectorAll('button')]
      .find((button) => button.innerText.trim() === '去结算')?.disabled));
    await enterQuantity('3');
    await leaveQuantity();
    await until(() => ui.evalInPage((selector) =>
      document.querySelector(selector)?.value === '3' && [...document.querySelectorAll('button')]
        .some((button) => button.innerText.trim() === '去结算' && !button.disabled), input), '合法的数量保存成功');
    assert.deepEqual(updates().slice(before).map((response) => response.status), [409, 200]);
    await ui.navigate('/buyer/cart');
    await until(() => ui.evalInPage((selector) => document.querySelector(selector)?.value === '3', input), '重新打开购物车仍保留数量');
  });
  await ui.test('BR-17', async () => {
    const product = '350 mL 通勤保温杯';
    const field = 'input[aria-label="' + product + ' 数量"]';
    await ui.navigate('/buyer/cart');
    await ui.text(product);
    assert.ok(await ui.evalInPage(() => !document.body.innerText.includes('刷新价格与库存')));
    const useStepper = (action) => until(() => ui.evalInPage((label) => {
      const button = document.querySelector('button[aria-label="' + label + '"]');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    }, action + ' ' + product + ' 数量'), action + '数量');
    const waitSaved = (quantity) => until(() => ui.evalInPage((selector, value) =>
      document.querySelector(selector)?.value === value && [...document.querySelectorAll('button')]
        .some((button) => button.innerText.trim() === '去结算' && !button.disabled), field, quantity), '数量保存为 ' + quantity);
    await useStepper('增加');
    await waitSaved('4');
    await useStepper('减少');
    await waitSaved('3');

    await ui.navigate('/buyer/account');
    await ui.text('账号信息');
    assert.ok(await ui.evalInPage(() => !document.body.innerText.includes('买家账号不能获得运营权限')));
    await ui.click('退出登录', '.sf-account-grid button');
    await ui.route('/buyer/login');
    await ui.login(fixture.buyer, 'Ab1' + '😀'.repeat(17));
    await until(() => ui.evalInPage(() => location.pathname !== '/buyer/login' &&
      Boolean(JSON.parse(localStorage.getItem('sf.buyer.session') || 'null')?.token)), '重新登录成功');
    await ui.navigate('/buyer/cart');
    await waitSaved('3');

    const activityCount = () => requests.filter((row) => row.mode === 'real' &&
      row.path === '/api/v1/buyer/auth/activity' && row.status === 200).length;
    const beforeActivity = activityCount();
    await ui.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await ui.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await until(async () => activityCount() > beforeActivity, '实际键盘操作续期');
    const shortened = spawnSync(process.env.QA_PYTHON, [new URL('./qa_browser_fixture.py', import.meta.url).pathname,
      'buyer-idle'], { encoding: 'utf8' });
    assert.equal(shortened.status, 0, shortened.stderr);
    await ui.navigate('/buyer/account');
    await ui.text('账号信息');
    await ui.route('/buyer/login');
    await ui.text('登录已过期');
    await ui.login(fixture.buyer, 'Ab1' + '😀'.repeat(17));
    await ui.route('/buyer/account');
    await ui.navigate('/buyer/cart');
    await waitSaved('3');
  });
  await ui.test('BR-12', async () => {
    const fixtureGuide = spawnSync(process.env.QA_PYTHON, [
      new URL('./qa_browser_fixture.py', import.meta.url).pathname, 'guide',
    ], { encoding: 'utf8' });
    assert.equal(fixtureGuide.status, 0, fixtureGuide.stderr);
    const path = '/buyer/ai-guide/' + fixtureGuide.stdout.trim();
    await ui.navigate(path);
    await ui.text('保温杯推荐');
    await ui.text('购买建议');
    await ui.text('核对库存');
    assert.equal(await ui.evalInPage(() => document.querySelector('.sf-guide-history [aria-current="page"] .msg-title')?.innerText),
      '保温杯推荐');
    assert.ok(await ui.evalInPage(() => {
      const room = document.querySelector('.sf-buyer-chat-room');
      return room.querySelector('.sf-chat-markdown table') && room.querySelector('.sf-chat-markdown ul') &&
        !room.querySelector('.sf-chat-markdown a') && !room.innerText.includes('[1]') && !room.innerText.includes('转人工') && !room.innerText.includes('132');
    }));
    await ui.click('480 mL 通勤保温杯', '.sf-buyer-assist a');
    await ui.route('/buyer/products/family/demo-cup-travel');
    await ui.text('SF-DEMO-VK480');

    await ui.navigate(path);
    await ui.text('保温杯推荐');
    await ui.input('textarea[aria-label="消息内容"]', '帮我创建订单');
    await ui.click('发送', 'button');
    await ui.text('请在 10 分钟内确认');
    assert.ok(await ui.evalInPage(() => !document.querySelector('.sf-guide-order')));
    await ui.click('确认下单', '.sf-buyer-chat-room button');
    await ui.text('已为你创建待付款订单');
    assert.ok(await ui.evalInPage(() => document.querySelector('.sf-guide-order').innerText.includes('480 mL 通勤保温杯')));
    await ui.click('去结算', '.sf-guide-order a');
    await ui.text('模拟支付');
    await ui.navigate(path);
    await ui.click('取消订单', '.sf-guide-order button');
    await ui.click('取消订单', '.ant-popconfirm button');
    await ui.text('已取消');
    await ui.evalInPage(() => document.querySelector('button[aria-label="删除会话：保温杯推荐"]').click());
    await ui.text('删除导购会话');
    await ui.click('取消', '.ant-modal button');
    await ui.route(path);
    await ui.evalInPage(() => document.querySelector('button[aria-label="删除会话：保温杯推荐"]').click());
    await ui.click('删除', '.ant-modal button');
    await ui.route('/buyer/ai-guide');
    await ui.text('今天想选什么？');
    await until(() => ui.evalInPage(() => !!document.querySelector('.sf-guide-history') &&
      !document.querySelector('.sf-guide-history').innerText.includes('保温杯推荐')), '已删除会话从导购历史消失');
    await ui.navigate(path);
    await ui.text('无法打开会话');
  });
  await ui.test('BR-18', async () => {
    const seeded = spawnSync(process.env.QA_PYTHON, [new URL('./qa_browser_fixture.py', import.meta.url).pathname, 'purchase-layout'], { encoding: 'utf8' });
    assert.equal(seeded.status, 0, seeded.stderr || '示例规则与报价草稿已生成');
    const path = '/ops/purchase/' + seeded.stdout.trim();
    const resize = (width) => ui.command('Emulation.setDeviceMetricsOverride', {
      width, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await resize(1280);
    await ui.evalInPage(() => localStorage.clear());
    await ui.navigate('/ops/login');
    await ui.login(fixture.admin);
    await ui.route('/ops/governance');
    await ui.navigate('/ops/settings');
    await ui.text('当前生效优惠券');
    await ui.click('查看', '.sf-settings-content tbody button');
    await ui.text('优惠规则 v1');
    assert.ok(await ui.evalInPage(() => {
      const modal = document.querySelector('.sf-rule-preview');
      return modal.querySelectorAll('.sf-rule-products li').length > 0 &&
        [...modal.querySelectorAll('.sf-rule-fields dd')].every((field) => field.getBoundingClientRect().width > 80);
    }));
    await ui.evalInPage(() =>
      document.querySelector('.sf-rule-preview').closest('.ant-modal').querySelector('.ant-modal-close').click());
    await until(() => ui.evalInPage(() => !document.querySelector('.sf-rule-preview')?.getBoundingClientRect().height), '关闭优惠规则详情');
    await ui.click('售后政策', '[role="tab"]');
    await ui.text('售后条款');
    await ui.click('查看', '.sf-settings-content tbody button');
    await ui.text('售后政策 v1');
    await until(() => ui.evalInPage(() => {
      const terms = document.querySelector('.sf-rule-preview .sf-rule-section p');
      return terms?.getBoundingClientRect().width > 350 && terms.closest('.sf-rule-preview').innerText.includes('30 天');
    }), '售后条款在弹窗中占完整一行');
    await resize(390);
    await until(() => ui.evalInPage(() => innerWidth === 390 &&
      document.querySelector('.sf-rule-preview').clientWidth >= document.querySelector('.sf-rule-preview').scrollWidth), '窄屏政策弹窗不溢出');
    await resize(1280);
    await ui.navigate('/ops/governance/advice');
    await ui.text('想了解店铺的什么？');
    await ui.input('textarea[aria-label="管理问题"]', '店铺有什么需要处理的吗');
    await ui.click('发送', 'button');
    await ui.expectResponse('ops/advice/ask', 200);
    await ui.text('建议先看');
    await ui.input('textarea[aria-label="管理问题"]', '想核对一下有没有陌生的登录记录');
    await ui.click('发送', 'button');
    await ui.text('查看安全监控');
    await ui.input('textarea[aria-label="管理问题"]', '那过去 14 天呢？');
    await ui.click('发送', 'button');
    await until(() => ui.evalInPage(() => {
      const replies = document.querySelectorAll('.sf-management-reply');
      return replies.length === 3 && replies[2].querySelectorAll('details').length === 1 &&
        replies[2].innerText.includes('过去 14 天') && replies[2].innerText.includes('安全风险');
    }), '追问沿用安全主题并使用新的时间范围');
    await ui.click('新对话', 'button');
    await ui.text('想了解店铺的什么？');
    await ui.input('textarea[aria-label="管理问题"]', '根据现在的销售情况，如何改善店铺的营业');
    await ui.click('发送', 'button');
    await ui.text('先验证下单链路');
    await ui.input('textarea[aria-label="管理问题"]', '优惠券使用情况怎么样这七天以来');
    await ui.click('发送', 'button');
    await ui.text('暂无用券记录');
    await ui.text('店铺经营改进建议');
    await ui.text('店铺待办检查');
    await until(() => ui.evalInPage(() => {
      const history = document.querySelector('.sf-management-history').getBoundingClientRect();
      const chat = document.querySelector('.sf-management-chat').getBoundingClientRect();
      return Math.abs(history.top - chat.top) < 1 && Math.abs(history.bottom - chat.bottom) < 1;
    }), '桌面对话记录与对话框上下对齐');
    const chatScreenshot = await ui.command('Page.captureScreenshot', { format: 'png' });
    await writeFile(directory + '/management-chat.png', Buffer.from(chatScreenshot.data, 'base64'));
    await ui.navigate('/ops/governance/advice');
    await until(() => ui.evalInPage(() => document.querySelectorAll('.sf-management-history-item').length === 2), '刷新保留两个历史对话');
    await ui.evalInPage(() => {
      [...document.querySelectorAll('.sf-management-history-item')].find((item) => item.title === '店铺待办检查').click();
    });
    await ui.text('那过去 14 天呢？');
    await ui.click('经营日报', 'button');
    await ui.text('优先跟进');
    await ui.text('补货预警');
    await until(() => ui.evalInPage(() => {
      const options = [...document.querySelectorAll('.sf-management-priority-list button')];
      const option = options.find((button) => button.textContent.includes('促销约束审核'));
      if (!option) return false;
      option.click();
      return true;
    }), '切换待跟进事项');
    await until(() => ui.evalInPage(() =>
      document.querySelector('.sf-management-priority-detail h4')?.innerText === '促销约束审核'), '在右侧显示所选事项的依据');
    await until(() => ui.evalInPage(() => {
      const list = document.querySelector('.sf-management-priority-list').getBoundingClientRect();
      const detail = document.querySelector('.sf-management-priority-detail').getBoundingClientRect();
      return Math.abs(list.top - detail.top) < 1 && Math.abs(list.bottom - detail.bottom) < 1;
    }), '桌面待跟进清单与详情上下对齐');
    const dailyScreenshot = await ui.command('Page.captureScreenshot', { format: 'png' });
    await writeFile(directory + '/management-daily.png', Buffer.from(dailyScreenshot.data, 'base64'));
    await resize(390);
    await until(() => ui.evalInPage(() => {
      const report = document.querySelector('.sf-management-brief');
      return innerWidth === 390 && report.clientWidth >= report.scrollWidth &&
        report.querySelector('dl').children.length === 4;
    }), '窄屏管理日报不溢出');
    await ui.click('AI 对话', 'button');
    await ui.text('那过去 14 天呢？');
    await until(() => ui.evalInPage(() => {
      const chat = document.querySelector('.sf-management-chat');
      return innerWidth === 390 && chat.clientWidth >= chat.scrollWidth;
    }), '窄屏管理对话不溢出');
    await ui.click('历史对话', 'button');
    await ui.text('对话记录');
    await resize(1280);
    const deleteButton = 'button[aria-label="删除对话：店铺待办检查"]';
    await until(() => ui.evalInPage((selector) => !!document.querySelector(selector), deleteButton), '显示删除对话按钮');
    await ui.evalInPage((selector) => document.querySelector(selector).click(), deleteButton);
    await ui.text('删除这条对话？');
    await ui.click('取消', '.ant-popconfirm button');
    assert.ok(await ui.evalInPage((selector) => !!document.querySelector(selector), deleteButton));
    await ui.evalInPage((selector) => document.querySelector(selector).click(), deleteButton);
    await ui.click('删除对话', '.ant-popconfirm button');
    await ui.text('想了解店铺的什么？');
    await ui.navigate('/ops/governance/advice');
    await ui.text('店铺经营改进建议');
    await until(() => ui.evalInPage((selector) => {
      return !document.querySelector(selector) && document.querySelectorAll('.sf-management-history-item').length === 1;
    }, deleteButton), '删除当前对话并刷新后历史中只剩另一条');
    await ui.evalInPage(() => localStorage.clear());
    await ui.navigate('/ops/login');
    await ui.login(fixture.ops);
    await ui.route('/ops/stores');
    await ui.text(fixture.stores[0]);
    await ui.evalInPage((name) => {
      const shop = [...document.querySelectorAll('.sf-store-card')].find((element) => element.innerText.includes(name));
      [...shop.querySelectorAll('button')].find((button) => button.innerText.trim() === '进入店铺').click();
    }, fixture.stores[0]);
    await ui.route('/ops/workbench');
    await ui.navigate('/ops/purchase');
    await ui.text('QA 通勤杯补货方案');
    const planListShot = await ui.command('Page.captureScreenshot', { format: 'png' });
    await writeFile(directory + '/purchase-plans.png', Buffer.from(planListShot.data, 'base64'));
    const planAlignment = await ui.evalInPage(() => {
      const list = document.querySelector('.sf-purchase-list');
      const search = list.querySelector('.sf-purchase-list-search');
      const plan = list.querySelector('tbody .sf-table-link');
      const headings = [...list.querySelectorAll('thead th')];
      return {
        offset: search.getBoundingClientRect().left - plan.getBoundingClientRect().left,
        headings: headings.map((heading) => heading.innerText),
        alignments: headings.map((heading) => getComputedStyle(heading).textAlign),
      };
    });
    assert.ok(Math.abs(planAlignment.offset) < 1 &&
      planAlignment.alignments.every((alignment) => ['start', 'left'].includes(alignment)) &&
      !planAlignment.headings.includes('当前版本'), JSON.stringify(planAlignment));
    await resize(390);
    await until(() => ui.evalInPage(() => {
      const list = document.querySelector('.sf-purchase-list');
      const tableScroller = list.querySelector('.ant-table-content');
      return innerWidth === 390 && list.scrollWidth <= list.clientWidth + 1 &&
        tableScroller.scrollWidth > tableScroller.clientWidth;
    }), '窄屏仅表格横向滚动');
    await resize(1280);
    await ui.navigate(path);
    await ui.text('QA 通勤杯补货方案');
    await ui.text('预置报价');
    await ui.text('216 件');
    assert.ok(await ui.evalInPage(() => {
      const snapshot = document.querySelector('.sf-plan-snapshot');
      return [...snapshot.querySelectorAll('dl > div')].some((row) =>
        row.querySelector('dt').innerText === '安全库存数量' && row.querySelector('dd').innerText === '64');
    }));
    await resize(390);
    await until(() => ui.evalInPage(() => innerWidth === 390 &&
      document.querySelector('.sf-plan-detail').clientWidth >= document.querySelector('.sf-plan-detail').scrollWidth), '窄屏采购方案不溢出');
    await ui.click('提交待确认', '.sf-plan-detail button');
    await ui.text('提交补货方案待确认');
    await ui.click('提交待确认', '.ant-modal button');
    await until(() => ui.evalInPage(() => {
      const overview = document.querySelector('.sf-plan-detail .card-head');
      return overview?.innerText.includes('待确认') && !overview.querySelector('button');
    }), '采购方案与版本已进入待确认');
    await resize(1280);
    await ui.navigate('/ops/confirmations/purchase/' + seeded.stdout.trim());
    await ui.text('版本与采购记录');
    assert.ok(await ui.evalInPage(() => {
      const panels = [...document.querySelectorAll('.sf-plan-snapshot > section')];
      const [lines, state] = document.querySelector('.sf-purchase-review-overview').children;
      return panels.length === 2 && panels[0].offsetHeight === panels[1].offsetHeight &&
        Math.abs(lines.getBoundingClientRect().bottom - state.getBoundingClientRect().bottom) < 1 &&
        !document.querySelector('.sf-plan-evidence-meta').open;
    }));
    await ui.click('数据来源与版本', '.sf-plan-evidence-meta summary');
    await until(() => ui.evalInPage(() => {
      const metadata = document.querySelector('.sf-plan-evidence-meta');
      return metadata.open && [...metadata.querySelectorAll('dt')].some((field) => field.innerText === '站点');
    }), '展开快照数据来源');
    await ui.click('核对方案', '.sf-purchase-review button');
    await ui.text('核对采购方案');
    await ui.text('确认后将按当前方案版本生成站内采购单');
    assert.equal(await ui.evalInPage(() => !!document.querySelector('.sf-purchase-dialog textarea')), false);
    await resize(390);
    await until(() => ui.evalInPage(() => {
      const dialog = document.querySelector('.sf-purchase-dialog');
      const review = document.querySelector('.sf-purchase-review');
      return innerWidth === 390 && dialog.clientWidth >= dialog.scrollWidth &&
        review.clientWidth >= review.scrollWidth;
    }), '窄屏采购确认页和弹窗不溢出');
    await ui.click('确认并生成采购单', '.ant-modal button');
    await ui.text('采购单已生成');
    await until(() => ui.evalInPage(() =>
      document.querySelector('.sf-purchase-review-facts a')?.textContent.includes('SF-PO-')), '生成站内采购单');
    const orderLink = await ui.evalInPage(() => document.querySelector('.sf-purchase-review-facts a').getAttribute('href'));
    await resize(1280);
    await ui.navigate('/ops/purchase?tab=orders');
    await until(() => ui.evalInPage((href) => {
      const list = document.querySelector('.sf-purchase-list');
      const row = list?.querySelector(`tbody a[href="${href}"]`)?.closest('tr');
      if (!row) return false;
      const amount = row.querySelector('.sf-purchase-list-number');
      return amount.scrollWidth <= amount.clientWidth &&
        ![...list.querySelectorAll('thead th')].some((heading) => heading.innerText === '执行');
    }, orderLink), '采购单列表显示新单，提交编号移至详情');
    const orderListShot = await ui.command('Page.captureScreenshot', { format: 'png' });
    await writeFile(directory + '/purchase-orders.png', Buffer.from(orderListShot.data, 'base64'));
    await resize(390);
    await ui.navigate(orderLink);
    await ui.text('采购概况');
    await ui.text('待提交给供应商');
    await ui.text('暂无收货记录');
    await ui.click('查看单据凭证', '.sf-procurement-order-refs summary');
    await ui.text('执行 ID');
    await until(() => ui.evalInPage(() => {
      const page = document.querySelector('.sf-procurement-order');
      return innerWidth === 390 && page.clientWidth >= page.scrollWidth;
    }), '窄屏采购单详情不溢出');
    await resize(1280);
    await ui.navigate(orderLink + '/receipts');
    await ui.text('登记本批收货');
    await ui.evalInPage(() => document.querySelector('.sf-logistics-fields .ant-select')
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    await until(() => ui.evalInPage(() => {
      const option = [...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')]
        .find((item) => item.textContent.includes('SF-DEMO-VK350'));
      if (!option) return false;
      option.click();
      return true;
    }), '选择采购商品');
    await ui.input('.sf-logistics-fields input#quantity', '12');
    await ui.input('.sf-logistics-fields input#batch', 'QA-BROWSER-BATCH');
    await ui.click('核对本批收货', 'button');
    await ui.click('确认登记', '.ant-modal button');
    await ui.text('收货已登记');
    await ui.navigate('/ops/logistics/new');
    await ui.text('预计可用日期');
    await ui.text('国内库存 SKU');
    assert.equal(await ui.evalInPage(() => !!document.querySelector('[aria-label="采购单"]')), false);
    assert.ok(await ui.evalInPage(() => {
      const date = document.querySelector('.sf-logistics-fields .ant-picker').getBoundingClientRect();
      const route = document.querySelector('.sf-logistics-fields input#route').getBoundingClientRect();
      return Math.abs(date.width - route.width) < 1 && Math.abs(date.height - route.height) < 1;
    }), '预计可用日期与路线输入框等高等宽');
    await ui.evalInPage(() => document.querySelector('.sf-logistics-fields .ant-select')
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    await until(() => ui.evalInPage(() => {
      const option = [...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')]
        .find((item) => item.textContent.includes('SF-DEMO-VK350'));
      if (!option) return false;
      option.click();
      return true;
    }), '选择国内库存 SKU');
    await ui.input('.sf-logistics-fields input#quantity', '12');
    await ui.input('.sf-logistics-fields input#batch', 'QA-SHIP-BATCH');
    await ui.input('.sf-logistics-fields input#channel', '空运');
    await ui.input('.sf-logistics-fields input#route', '深圳 → 洛杉矶');
    await ui.evalInPage(() => document.querySelector('.sf-logistics-fields .ant-picker input').click());
    await until(() => ui.evalInPage(() => {
      const today = document.querySelector('.ant-picker-dropdown:not(.ant-picker-dropdown-hidden) .ant-picker-cell-today .ant-picker-cell-inner');
      if (!today) return false;
      today.click();
      return true;
    }), '填写发运计划日期');
    await ui.click('核对计划', 'button');
    await ui.click('创建货件', '.ant-modal button');
    await ui.text('QA-SHIP-BATCH');
    await ui.click('更新数量', 'button');
    await ui.input('#shipment-quantities input[id$="_shipped_qty"]', '12');
    await ui.input('#shipment-quantities input[id$="_received_qty"]', '9');
    await ui.click('保存并同步库存', '.ant-modal button');
    await ui.text('计划 12 件，已发 12 件，接收 9 件');
    await ui.navigate('/ops/logistics?keyword=QA-SHIP-BATCH');
    await ui.text('12 / 12 / 9');
    await ui.text('部分接收');
    await ui.command('Emulation.clearDeviceMetricsOverride');
  });
});

async function sendBuyerMessageAfterImeConfirmation(ui, firstLine, secondLine) {
  const selector = 'textarea[aria-label="消息内容"]';
  await ui.input(selector, firstLine);
  await ui.evalInPage((css) => {
    const input = document.querySelector(css);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, selector);

  for (const ime of [{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }]) {
    assert.equal(await ui.evalInPage((css, eventInit) => {
      const enter = new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, isComposing: eventInit.isComposing,
      });
      Object.defineProperty(enter, 'keyCode', { value: eventInit.keyCode });
      return document.querySelector(css).dispatchEvent(enter);
    }, selector, ime), true, '输入法确认键由浏览器处理');
    assert.equal(await ui.evalInPage((css) => document.querySelector(css).value, selector), firstLine);
    assert.equal(await ui.evalInPage((line) => [...document.querySelectorAll('.sf-chat-plain')]
      .some((message) => message.textContent.includes(line)), firstLine), false, '确认输入法候选词时没有发送');
  }

  await ui.command('Input.insertText', { text: 'ml' });
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await ui.command('Input.dispatchKeyEvent', { ...key, type: 'keyDown', modifiers: 8, text: '\r' });
  await ui.command('Input.dispatchKeyEvent', { ...key, type: 'keyUp', modifiers: 8 });
  assert.equal(await ui.evalInPage((css) => document.querySelector(css).value, selector), firstLine + 'ml\n');
  await ui.command('Input.insertText', { text: secondLine });
  await until(() => ui.evalInPage(() => [...document.querySelectorAll('.sf-chat-compose-row button')]
    .some((button) => button.textContent.trim() === '发送' && !button.disabled)), '会话已加载并可发送');
  await ui.command('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: '\r' });
  await ui.command('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
  await until(() => ui.evalInPage((message) => [...document.querySelectorAll('.sf-chat-plain')]
    .some((item) => item.textContent === message), firstLine + 'ml\n' + secondLine), '确认完输入法后可以另按回车发送');
}

await runBrowser('mock', Number(process.env.QA_MOCK_PORT), async (ui) => {
  await ui.test('MK-01', async () => {
    await ui.navigate('/buyer/login');
    await ui.click('一键填入', 'button');
    await ui.submit();
    await ui.route('/buyer/home');
    await ui.navigate('/buyer/search?q=200W');
    await ui.route('/buyer/search');
    await ui.text('200W');
    await ui.navigate('/buyer/orders');
    await ui.route('/buyer/orders');
    await ui.text('我的订单');
    await ui.navigate('/buyer/cart');
    await ui.route('/buyer/cart');
    await ui.text('购物车需要连接本地后端');
  });
  await ui.test('MK-02', async () => {
    await ui.navigate('/ops/login');
    await ui.click('以此账号登录', '.auth2-demo:first-child button');
    await ui.route('/ops/stores');
    await ui.text('SellerFlow US 旗舰店');
    await ui.evalInPage(() => {
      const shop = [...document.querySelectorAll('.sf-store-card')].find((card) => card.innerText.includes('SellerFlow US 旗舰店'));
      const button = shop && [...shop.querySelectorAll('button')].find((item) => item.innerText.trim() === '进入店铺');
      if (!button) throw new Error('No demo US shop action');
      button.click();
    });
    await ui.route('/ops/workbench');
    await ui.text('待办');
    for (const [page, label] of [
      ['/ops/products', '商品目录'], ['/ops/inventory', '库存监控'], ['/ops/purchase', '采购管理'],
      ['/ops/logistics', '物流'], ['/ops/service', '客服工作台'], ['/ops/after-sales', '售后'],
    ]) {
      await ui.navigate(page);
      await ui.route(page);
      await ui.text(label);
    }
  });
  await ui.test('MK-05', async () => {
    await ui.navigate('/ops/confirmations/purchase/plan_0071');
    await ui.click('核对方案', '.sf-purchase-review button');
    await ui.text('确认后将生成模拟采购单。');
    assert.equal(await ui.evalInPage(() => !!document.querySelector('.sf-purchase-dialog textarea')), false);
    await ui.click('确认并生成采购单', '.ant-modal button');
    await until(() => ui.evalInPage(() =>
      document.querySelector('.sf-purchase-review-facts a')?.textContent.includes('SF-PO-2026-')), '点击采购执行直接生成模拟采购单');
  });
  await ui.test('MK-03', async () => {
    await ui.navigate('/buyer/ai-guide');
    await ui.route('/buyer/ai-guide');
    await ui.click('新建会话', 'button');
    await sendBuyerMessageAfterImeConfirmation(ui, '房车配什么太阳能板？还想看看 450', '请分开说。');
    await ui.text('可以先按用途、安装面和电压比较下面的商品');
    assert.equal(await ui.evalInPage(() => !!document.querySelector('.sf-buyer-chat-room .sf-buyer-citations')), false);
    await ui.command('Page.reload');
    await ui.text('可以先按用途、安装面和电压比较下面的商品');
  });
  await ui.test('MK-04', async () => {
    await ui.navigate('/buyer/products/prod_sp200f');
    await ui.click('咨询店铺', 'button');
    await ui.click('转人工', 'button');
    await ui.input('#chat-handoff-reason', '请人工核对安装方式');
    await ui.click('确认转交', 'button');
    await ui.text('等待店铺客服接入');
    const thread = await ui.evalInPage(() => ({
      path: location.pathname,
      ticket: document.querySelector('.sf-buyer-chat-scroll .ant-alert-description')?.textContent.trim().split(/\s+/).at(-1)
    }));
    assert.ok(thread.ticket && thread.path.startsWith('/buyer/messages/'), '转交回执包含工单及店铺会话');
    await ui.navigate('/ops/service');
    await ui.click(thread.ticket, 'a');
    await ui.text('请人工核对安装方式');
    await ui.input('#service-reply', '演示客服已核对，请查看安装说明。');
    await ui.click('发送回复', 'button');
    await ui.text('演示客服已核对，请查看安装说明。');
    await ui.text('已处理');
    await ui.evalInPage((ticket) => {
      const key = 'sf.mock.buyer-chat.v1';
      const rows = JSON.parse(localStorage.getItem(key));
      rows.find((row) => row.ticket_id === ticket).humanIdleSince = Date.now() - 12 * 60_000;
      localStorage.setItem(key, JSON.stringify(rows));
    }, thread.ticket);
    await ui.navigate(thread.path);
    await ui.text('演示客服已核对，请查看安装说明。');
    await ui.text('还需要继续人工服务吗？');
    assert.ok(await ui.evalInPage(() => document.querySelector('.sf-chat-bubble .sf-human-service-actions').innerText.includes('结束人工')));
    await ui.click('继续人工', '.sf-chat-bubble button');
    await ui.text('已继续人工服务。请发送你的问题，20 分钟内没有新消息将自动结束。');
    await until(() => ui.evalInPage(() => !document.querySelector('.sf-human-service-actions')), '继续人工后等待用户提问');
    await sendBuyerMessageAfterImeConfirmation(ui, '可以再确认一下 1200', '这个规格吗？');
    await ui.navigate('/ops/service');
    await ui.text('待回复');
    await ui.click(thread.ticket, 'a');
    await ui.input('#service-reply', '已再次核对。');
    await ui.click('发送回复', 'button');
    await ui.text('已再次核对。');
    await ui.evalInPage((ticket) => {
      const key = 'sf.mock.buyer-chat.v1';
      const rows = JSON.parse(localStorage.getItem(key));
      rows.find((row) => row.ticket_id === ticket).humanIdleSince = Date.now() - 12 * 60_000;
      localStorage.setItem(key, JSON.stringify(rows));
    }, thread.ticket);
    await ui.navigate(thread.path);
    await ui.click('结束人工', '.sf-chat-bubble button');
    await ui.text('人工服务已结束，已切回 AI 客服。');
    await ui.navigate('/ops/service');
    await ui.text('已结束');
  });
});

await writeFile(directory + '/browser-results.json', JSON.stringify({ results, requests, browserErrors }, null, 2));
if (results.some((row) => row.result !== 'PASS') || browserErrors.length ||
    requests.some((row) => row.mode === 'mock')) process.exitCode = 1;
