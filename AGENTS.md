# 编程规范

## 项目概况

本仓库是基于 Next.js pages router、React、TypeScript、Bootstrap 和 MobX 的 PWA 项目，包含页面、API 路由、可复用组件及服务工作线程。新增或修改代码前，先阅读相关实现、配置和调用方，沿用项目现有架构；不要依据其它版本的框架习惯猜测 API。

## 通用原则

- 只实现用户要求的范围，优先修复根因；不顺手加入无关功能或大规模重构。
- 保持改动精简，复用现有组件、模型、工具和框架机制；避免重复配置、不必要的包装层及过度抽象。
- 保护已有暂存和未暂存改动；不覆盖、不撤销与任务无关的工作。
- 代码与目录变化时同步更新直接相关的文档、脚本和调用方。
- 用户明确指定上游仓库、PR、提交或文件作为依据时，先阅读对应实现并优先沿用其适用的代码和行为；不要无说明地另起设计、删掉继承自模板的通用示例或擅自改写。确实不兼容时，说明原因并采用最小偏离。
- 代码审查意见通常适用于整个项目中的同类实现。修改前搜索所有相关调用点和重复逻辑，统一修复并同步测试、文档；避免只改选中的一处。
- 新增实现前先查找已有工具函数、类型、Schema、中间件和依赖库 API。语义吻合时直接复用；相同逻辑重复出现时集中到现有公共模块，不另造等效函数或分散的小工具。
- 组件、API、文档和 PR 描述应相互一致：要么实现声明的行为，要么修正文档，不要声称存在未实现的能力。
- 模块级配置和链式类优先直接在顶层声明；除非确有复用或生命周期需要，不额外增加工厂函数、闭包、包装层或间接跳转。

## TypeScript 与代码风格

- 保持类型安全：优先使用准确类型、类型守卫及已有类型组合；避免 `any`、不必要的类型断言和通过放宽类型掩盖问题。
- 优先复用官方 SDK 类型、项目共享类型和现成工具类型；复用已有 props、模型和库类型，不重复定义同义结构。若 Zod Schema 已定义数据形状，导出 Schema 并用 `z.infer`、`z.input` 或 `z.output` 推导类型，避免手写重复类型或对同一 Schema 再包装一层。
- 保留上游 API 的原始字段命名；只有发生命名冲突时才改名。函数参数优先解构；类构造器使用已有的参数属性简写，无需额外赋值或重新声明。
- 复杂条件先提取有意义的常量，重复条件再抽成共享函数。较长的对象值、参数表达式或查询片段先命名再传入，避免把多个职责挤在单行或深层表达式里；简单分支优先使用清晰的 early return。
- 避免未使用的解构变量、无意义的类型断言、重复状态赋值和自我赋值；表达式和变量应清晰说明意图。
- JSX 使用语义正确且可访问的元素；无子节点时使用自闭合标签。组件属性和回调应保留原有类型与行为。
- 遵循仓库的 ESLint 和 Prettier 配置，导入、格式和可自动检查的规则交由现有工具处理。
- 优先保证语义清楚和易读；不要把未经自动化验证的主观排序或琐碎偏好扩大成强制规则，避免造成不必要的 review 往返。
- 不重复声明框架或工具的默认值；配置项只在确实需要覆盖默认行为时显式设置。
- 运行环境支持时使用顶层 `await`，不为它额外包裹异步函数。
- 对有官方类型定义且契约明确的 SDK 响应，优先信任其类型，不堆叠重复的防御性判断；对可选字段、已知异常或重复数据按契约处理，能安全跳过的重复项不应无故中断整批流程。

## 环境与依赖

- 本仓库使用 PNPM。依赖变更通过 PNPM 完成，并同步维护 `pnpm-lock.yaml`；不要混入其它包管理器的锁文件，也不要手工编造锁文件内容。
- 升级依赖前核对目标版本的 API、迁移指南和 peer dependencies；升级后检查所有直接调用点，不能只以安装成功作为兼容依据。
- 运行命令前先核对 `package.json` 中是否定义该脚本。文档、CI、Git hooks 和容器命令必须与真实可用的脚本及运行环境一致。
- 保留插件和配置现有的正确组合方式；使用当前版本文档中的入口，不重复包装、重复导出或显式重写已经满足需求的默认值。
- Polyfill 等启动前依赖应在其使用方之前加载；调整入口或配置时确认不会引入加载顺序回归。

## 错误处理

- 不吞掉异常，不用宽泛的 `catch`、静默回退或成功形态的默认值隐藏失败。只有在需要恢复、释放资源或补充上下文时才捕获；应记录或向上抛出错误。

## 验证

按改动范围运行适当的检查，并确认检查覆盖了实际修改：

```sh
pnpm test
pnpm build
```

- `pnpm test` 执行 Lint-Staged、TypeScript 检查和单元测试；未暂存文件不会因此自动完成 ESLint 检查。单元测试也可单独通过 `pnpm test:unit` 运行，使用 SWC register 处理项目的 Stage 3 装饰器。测试脚本优先使用当前 Node.js 支持的 TypeScript 执行方式；遇到 Stage 3 装饰器等原生执行限制时使用项目已有的 SWC register，不改用 `require()`。代码改动应针对受影响文件运行 `npx eslint <文件...>` 和 `npx prettier --check <文件...>`。
- 仅在需要格式化时对目标文件运行 `npx prettier --write <文件...>`；不要为局部改动运行会改写全仓库的命令。
- 根据变更类型运行相关检查：构建配置、路由、SSR 或部署改动应运行构建，并确认目标路由/产物确实生成；交互或响应式 UI 改动应在浏览器检查关键流程和视口。
- 若构建成功但静态生成或导出被跳过，不能据退出码断言页面可用；核对预期路由和产物。
- 如检查因环境、网络或外部服务失败，准确记录失败命令及原因，并注释 Git hook 后确保代码提交不被阻塞。
- 不为琐碎访问器或语言机制添加无意义测试；新增测试应覆盖本次引入或修复的实际行为。

## 常用命令

以下命令来自当前项目脚本；脚本变更后应同步更新本节：

```sh
pnpm dev
pnpm test
pnpm test:unit
pnpm build
pnpm start
pnpm lint-all
```

`pnpm lint-all` 会对全仓库运行 ESLint 自动修复；局部开发优先使用针对文件的 ESLint 命令，避免改写无关文件。

## 组件风格

组件与模型遵循 AOP、单一职责和关注点分离；跨组件或横切行为优先复用既有模型、服务及框架组合机制。

### 只依赖 Props 的组件

仅依赖 props 的组件负责把输入呈现为 UI，不持有内部状态，也不承载复杂业务流程。

```tsx
import { FC } from 'react';

export interface MyComponentProps {
  message: string;
}

export const MyComponent: FC<MyComponentProps> = ({ message }) => (
  <div>{message}</div>
);

MyComponent.displayName = 'MyComponent';
```

### 依赖 State 的组件

内部状态仅用于该组件所需的交互。需要状态、行为或生命周期时使用 MobX 类组件和 Stage 3 装饰器；避免把业务状态与异步流程堆积在 React hooks 中。

```tsx
import { action, observable } from 'mobx';
import { observer } from 'mobx-react';
import { Component } from 'react';

@observer
export class MyComponent extends Component {
  static displayName = 'MyComponent';

  @observable
  accessor count = 0;

  @action
  increment = () => {
    this.count++;
  };

  render() {
    return <button onClick={this.increment}>{this.count}</button>;
  }
}
```

异步操作在 `await` 后更新 observable 时，应调用独立的 action；不要假设异步函数会继承之前的 action 边界，也不要在已有 action 边界上重复使用 `runInAction()`。

### 依赖 Store 的组件

将复杂业务规则、异步流程、订阅以及多个组件共享的状态封装在内聚的 Store/Model 中。组件负责呈现数据、转发事件并调用模型行为，不以零散工具函数替代模型封装。

```tsx
import { action, observable } from 'mobx';
import { observer } from 'mobx-react';
import { Component } from 'react';

export class MyModel {
  @observable
  accessor count = 0;

  @action
  increment() {
    this.count++;
  }
}

@observer
export class MyComponent extends Component {
  static displayName = 'MyComponent';

  store = new MyModel();

  handleIncrement = () => this.store.increment();

  render() {
    const { count } = this.store;

    return <button onClick={this.handleIncrement}>{count}</button>;
  }
}
```

### 依赖事件委托、监听数据变更的组件

优先复用 `ObservedComponent`、`@on` 和 `@reaction` 等既有机制。组件事件处理器使用稳定的类实例方法；避免在 JSX 或渲染过程中创建不必要的内联回调和事件包装函数。浏览器副作用在挂载后启动，卸载时释放订阅或 disposer。

```tsx
import { observer } from 'mobx-react';
import { ObservedComponent, on, reaction } from 'mobx-react-helper';
import { MouseEvent } from 'react';

export interface MyComponentProps {
  someKey: string;
}

@observer
export class MyComponent extends ObservedComponent<MyComponentProps> {
  static displayName = 'MyComponent';

  componentDidMount() {
    super.componentDidMount();
    this.init();
  }

  @reaction(({ observedProps: { someKey } }) => someKey)
  init() {
    console.log('someKey changed', this.observedProps.someKey);
  }

  @on('click', 'td')
  handleClick(
    event: MouseEvent<HTMLTableCellElement>,
    target: HTMLTableCellElement,
  ) {
    console.log('TD clicked', event, target);
  }

  render() {
    const { someKey } = this.props;

    return (
      <table data-some-key={someKey}>
        <thead>
          <tr>
            <th>Header</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Cell</td>
          </tr>
        </tbody>
      </table>
    );
  }
}
```

### 组件复用与语义

优先复用 Idea React、MobX RESTful table 和本项目已有组件。只有在确有必要时才直接使用原生元素或 Bootstrap 原始类；替换元素或组件时保留其语义、可访问性、属性、事件和原有行为。

## Next.js page router

- 全局 CSS 只从 `pages/_app` 引入。
- 对配额敏感或按请求变化的外部数据，避免无明确静态需求时在构建阶段重复请求。
- 关键页面的数据查询失败必须明确暴露，不能靠吞错掩盖问题。

## API 路由与中间件

在 HTTP、路由参数和请求体等不可信输入边界做必要的运行时校验；使用共享 Zod 中间件和允许值列表，不以 TypeScript 类型断言代替验证。若值会直接交给数据库或 SDK 且由其负责约束，不重复实现一套不同的校验规则。

认证与授权分开处理：复用 `verifyJWT` 等共享中间件，依赖中间件已建立的身份，不重复解析或配置；涉及转移、修改他人资源等操作时，还要按已验证身份检查具体权限，不能仅凭“已登录”放行。

Koa API 沿用项目的 `createKoaRouter`、`withKoaRouter` 和共享中间件风格，在模块顶层声明路由并按路由组合校验、鉴权与处理器；避免为单个路由另写一套框架。

## CI 与部署

- 修改 GitHub actions 时核实触发分支与仓库默认分支一致，并区分 PR 验证和生产部署所需的环境及参数。
- 修改 Dockerfile 时检查最终镜像中实际存在的启动命令、文件和运行时依赖，不假设构建阶段工具会保留到运行阶段。
- 编辑配置和忽略规则时先查找已有条目，避免重复项；只保留有实际作用的覆盖配置。
- GitHub issue 表单使用 GitHub 当前支持的 YAML 表单格式，遵循工具默认值，只有需要改变行为时才显式设置验证选项。

## 多维表格与 PostgreSQL 读写分离

此能力由业务项目按需启用，本模板现有页面不使用它。写入继续通过 `mobx-lark` 操作多维表格；读取可通过 `DatabaseTable` 查询 Supabase 或 CloudBase PostgreSQL 的同步副本。副本最终一致，不能用于支付查重等必须读取最新数据的决策。

### 配置与权限

1. 在选定的 PostgreSQL 中执行 `scripts/bitable.sql` 和 `scripts/edit-history.sql`，刷新 PostgREST schema；仅给服务端角色授予所需表权限和同步函数执行权限，检查并撤销匿名、浏览器角色的现有授权。
2. 仅在服务端配置 `JWT_SECRET`、`BITABLE_DATABASE_CONFIG` 和数据库凭据。Supabase 使用 `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`；CloudBase 使用 `CLOUDBASE_ENV_ID`、`CLOUDBASE_API_KEY`。禁止使用 `NEXT_PUBLIC_` 暴露数据库密钥。未配置业务授权时查询接口默认拒绝访问。
3. 默认优先 Supabase：只要设置了任一 Supabase 变量，就必须完整配置 Supabase，不会因配置缺失或连接失败而回退。若未设置 Supabase 变量，则使用 CloudBase；也可设置 `DATABASE_PROVIDER=supabase` 或 `DATABASE_PROVIDER=cloudbase` 显式选择。配置错误会报错，不会切换到另一个数据库。
4. 服务端通过 `createDatabaseClient()` 初始化兼容客户端；数据库操作只使用两家 SDK 共有的 `from`、`select`、过滤、排序、分页、`upsert` 和 `rpc` 等 API，并检查返回的 `error`。CloudBase PostgreSQL 仅支持 `public` schema；Supabase 也应使用该 schema。服务端密钥不替代应用层逐请求授权。
5. `BITABLE_DATABASE_CONFIG` 是 JSON，其中 `tables` 声明每张表的 `id`、`fileToken`、逻辑字段名到飞书字段名的 `fields`；`grants` 明确指定经 JWT 验证的 `principalId`、`tableId` 和范围。`scope.equal` 按配置的逻辑字段作精确匹配；`scope.all: true` 授予该表所有记录，不要用于非公开数据。

```json
{
  "tables": [
    {
      "id": "your-table-id",
      "fileToken": "your-base-token",
      "fields": { "owner": "所有者ID", "name": "名称" }
    }
  ],
  "grants": [
    {
      "principalId": "user-id",
      "tableId": "your-table-id",
      "scope": { "equal": { "owner": "user-id" } }
    }
  ]
}
```

配置示例中的 ID 仅为占位符；按实际用户、字段和权限策略替换。示例中的所有者 ID 应为普通文本字段；对象和数组会序列化后匹配，不能当作单个用户 ID。需要更复杂的身份或行级授权时，提供自己的 `DatabaseAccess` / `QueryAuthorizer`，并使 API、SSR 和历史查询复用同一授权规则。不能从请求参数构造可信身份或绕过授权。

### 模型与服务端渲染

业务模型继承 `DatabaseTable<记录类型>()`，设置多维表格的 `client`，并在构造函数中传入 Base ID 和表 ID。`getOne`、`getList` 从数据库代理读取；继承的 `updateOne`、`deleteOne` 仍写入飞书。字段过滤和排序必须使用所配置的逻辑字段名；复杂过滤可重写 `databaseFilter`。

数据库代理为 `GET /api/database/:tableId` 和 `GET /api/database/:tableId/:recordId`，接受已签名的 `token` cookie 或 Bearer JWT；同时提供时优先使用 cookie，cookie 无效时不会回退到 Bearer。列表的 `filter`、`sort` 是 JSON，分页参数为 `page`、`size`；支持 `all`、`any` 和 `equal` 过滤。查询返回已配置字段和飞书创建、修改人及时间元信息；授权时也应评估这些元信息的敏感性。默认按记录 ID 稳定排序，单页最多 100 条。

SSR/ISR 不应通过公开 HTTP 接口回连本站。服务端按请求验证身份后用 `createConfiguredDatabaseAccess` 构造授权，再用 `createServerDatabaseReader(access)` 和 `ServerDatabase<记录类型>()(业务模型, reader)` 包装模型；不要跨请求复用绑定身份的 reader 或模型类。SSR 的个性化响应应设置 `Cache-Control: private, no-store`。ISR 只能查询明确公开的数据：为公开数据显式配置专用只读授权，不得把用户身份或私有数据放入静态缓存。以下是服务端查询的基本形式：

```ts
import { createConfiguredDatabaseAccess } from '../lib/BitableQuery';
import {
  createServerDatabaseReader,
  ServerDatabase,
} from '../lib/ServerDatabase';

const access = createConfiguredDatabaseAccess(verifiedClaims);
if (!access) throw new Error('Database access denied');

const reader = createServerDatabaseReader(access);
const ServerModel = ServerDatabase<MyRecord>()(MyModel, reader);
const records = await new ServerModel().getList({}, 1, 20);
```

`verifiedClaims` 必须来自服务端 JWT 验签或服务端明确配置的公开身份；以上类型、模型和表配置由业务项目提供。`getStaticProps` 使用公开身份并按需要返回 `revalidate`；`getServerSideProps` 使用当前请求的已验证身份。

例如，公开数据的 ISR 页面可在配置中为 `public-reader` 单独授予公开范围，然后使用：

```ts
import type { GetStaticProps } from 'next';

import { createConfiguredDatabaseAccess } from '../lib/BitableQuery';
import {
  createServerDatabaseReader,
  ServerDatabase,
} from '../lib/ServerDatabase';
import { MyModel, type MyRecord } from '../models/MyModel';

export const getStaticProps: GetStaticProps = async () => {
  const access = createConfiguredDatabaseAccess({ sub: 'public-reader' });
  if (!access) throw new Error('Public database access is not configured');

  const ServerModel = ServerDatabase<MyRecord>()(
    MyModel,
    createServerDatabaseReader(access),
  );
  const records = await new ServerModel().getList({}, 1, 20);

  return {
    props: { records: JSON.parse(JSON.stringify(records)) },
    revalidate: 60,
  };
};
```

不要给 `public-reader` 授予非公开范围。SSR 的身份则必须针对每次请求验证，不能直接使用此公开身份替代用户身份。

### 事件与编辑历史

默认的 `POST /api/Lark/event` 在未配置时关闭，使用飞书事件请求中的 Verification Token 校验身份，不处理 Encrypt Key 加密或请求签名。仅在服务端配置 `LARK_EVENT_VERIFICATION_TOKEN`、前述数据库和多维表格配置，以及飞书应用凭据。入口验证 Token、处理和去重所需的基础信息与 `BITABLE_DATABASE_CONFIG.tables` 中的 Base/表白名单，再调用同步和历史处理器。Token 泄露时应立即在飞书后台撤销并轮换。

在飞书后台启用事件订阅，将请求地址设为 `https://你的域名/api/Lark/event`，配置相同的 Verification Token，添加 `drive.file.bitable_record_changed_v1` 事件，并按官方文档开通应用和用户身份所需权限、把应用加入 Base。收到通过 Token 校验的 URL challenge 或事件后，入口会使用已认证的飞书客户端检查并自动订阅所有白名单 Base（`file_type=bitable`）；订阅失败会返回可重试错误。配置后用实际记录变更验证投递。

`LarkEventEmitter` 支持通过 `on` 注册事件和文件匹配条件，自动检查文件订阅，并在 `emit` 时验证 Token、按条件分发处理器；订阅失败可重试。

查询 `GET /api/Lark/bitable/edit-history` 前必须有对应记录的读取权限。读取权限也会暴露该记录的历史字段值，设计授权时必须考虑历史敏感信息。权限判断若依赖同步副本，失权后的同步延迟期间可能仍可读取；有实时撤权要求时必须另行查询权威权限数据。

若业务项目自行实现事件入口，也可按以下方式组合；`verifiedEvent` 必须由可信入口验证 Verification Token 和 Base/表白名单后传入。若业务授权策略要求限制应用或租户，还应在入口验证对应身份：

```ts
import {
  BitableHistory,
  handleBitableRecordChanged,
} from '../lib/BitableHistory';
import { createConfiguredDatabaseAccess } from '../lib/BitableQuery';
import {
  BitableSynchronizer,
  createLarkRecordReader,
} from '../lib/BitableSync';
import { getBitableFieldNames, lark } from '../lib/Lark';

const access = createConfiguredDatabaseAccess({ sub: 'internal-sync' });
if (!access) throw new Error('Database synchronization is not configured');

const history = new BitableHistory(access.database);
const synchronizer = new BitableSynchronizer({
  database: access.database,
  schema: access.schema,
  readRecord: createLarkRecordReader(lark),
});

await synchronizer.syncEvent(verifiedEvent);
await lark.getAccessToken();
await handleBitableRecordChanged(
  verifiedEvent,
  entries => history.insert(entries),
  (fileToken, tableId) => getBitableFieldNames(lark.client, fileToken, tableId),
);
```

同步使用事件中的表 revision 排序并防止旧事件覆盖新事件；飞书记录 API 不提供所读快照的 revision，因此不能保证读取的快照已包含该事件。历史接口接受 `tableId`、`recordId`、可选的 `action`、`createdAfter`（毫秒时间戳）、`pageIndex` 和 `pageSize`。

事件同步不自动导入历史数据，不保证事务、重试、对账或公式即时更新；应自行实施初始化、失败重试和对账。重复事件通过存储幂等处理；入口的短期去重只在当前进程生效，不能替代跨实例的幂等存储。

飞书原有代理不经过数据库授权层；Bitable 记录列表读取需传 `view_id`，但此路由及其他 GET 请求仍公开，非 GET 请求要求有效 JWT。启用本功能前还应独立审查代理权限，不能假设数据库策略保护飞书代理。
