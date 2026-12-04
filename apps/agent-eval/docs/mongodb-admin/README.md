# MongoDB 原生命令

根据部署场景选择文件，在 mongosh 中核对数据库名和集合名后执行。

| 场景 | 操作 |
| --- | --- |
| 新库 | [创建四个普通集合](create-collections.txt)。若部分集合已经存在，只执行缺少集合对应的创建命令。 |
| 已有普通集合升级 SPEC-055 | 直接升级应用。工作区排除目录是可选字段，已有案例无需回填。[升级说明](update-collections.txt) |
| 明确需要清空重建 | 先停写并备份。[重建命令](rebuild-collections.txt) 会永久删除四个集合及其中的数据，再创建普通集合。 |

应用事务需要副本集或支持事务的分片集群。运行账号需要业务集合的 CRUD 和数据库的 `listCollections` 权限。评分器集合名为 `agent_eval_llm_scorers`。

若旧部署已安装严格的集合规则，保存案例时出现 MongoDB 错误 121，可由 DBA 检查现有规则是否拒绝新增的 `workspace.evidenceExcludeDirs`。错误 13 表示账号权限不足。旧版本专用升级材料 `upgrade-ddf8f3d-to-55ff3bc.txt` 仅供查询历史部署，不适用于 SPEC-055。
