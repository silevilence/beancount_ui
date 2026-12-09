/** Offline recovery summary for installations that cannot open the deployment guide. */
export default function RecoveryHelp() {
  return (
    <details>
      <summary>部署配置与整机恢复</summary>
      <p>GitHub 同步保存账本文本与索引。完整恢复需要以下数据的同一批备份。</p>
      <ul>
        <li>账本目录 ledger：交易、索引与 Git 历史（包括 .git）。</li>
        <li>
          应用状态目录
          state：订单实收、库存操作记录、待确认请求、布局、备份设置与认证。
        </li>
        <li>已启用库存联动时：另行备份 Grocy 数据库和数据卷。</li>
      </ul>
      <p>
        停止写入及相关服务，备份完整目录。恢复时先还原同一批数据和原挂载，再启动服务、核对账本与库存日志。容器项目的访问口令文件也需保留。
      </p>
      <a
        href="https://github.com/silevilence/beancount_ui/blob/HEAD/docs/deployment.md"
        target="_blank"
        rel="noreferrer"
      >
        查看部署、升级与恢复指南
      </a>
    </details>
  );
}
