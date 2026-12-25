import type { DdlMigration } from './db-migrations.js'

// 仅首次升级回填。保留审计元数据，不触碰原始密文、成员自定义角色或收藏内容。
export const databaseSecurityMigration: DdlMigration = {
  id: '20261225_030_database_access_and_privacy',
  description: '引入逐库访问和导出批准，清理旧掩码、SQL 原文与驱动错误',
  tables: [{
    name: 'asset_database_access',
    createSql: `CREATE TABLE IF NOT EXISTS asset_database_access (
      database_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      allow_export BOOLEAN NOT NULL DEFAULT false,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (database_id, user_id)
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    columns: [
      { name: 'database_id', definitionSql: 'INTEGER NOT NULL' },
      { name: 'user_id', definitionSql: 'INTEGER NOT NULL' },
      { name: 'allow_export', definitionSql: 'BOOLEAN NOT NULL DEFAULT false' },
      { name: 'created_at', definitionSql: 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)' }
    ]
  }],
  indexes: [{
    table: 'asset_database_access',
    indexName: 'asset_database_access_user_id_idx',
    createSql: 'CREATE INDEX asset_database_access_user_id_idx ON asset_database_access(user_id)'
  }],
  foreignKeys: [
    {
      table: 'asset_database_access',
      referencedTable: 'asset_databases',
      constraintName: 'asset_database_access_database_id_fkey',
      addSql: 'ALTER TABLE asset_database_access ADD CONSTRAINT asset_database_access_database_id_fkey FOREIGN KEY (database_id) REFERENCES asset_databases(id) ON DELETE CASCADE ON UPDATE CASCADE'
    },
    {
      table: 'asset_database_access',
      referencedTable: 'users',
      constraintName: 'asset_database_access_user_id_fkey',
      addSql: 'ALTER TABLE asset_database_access ADD CONSTRAINT asset_database_access_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE'
    }
  ],
  postMigrateSql: [
    "ALTER TABLE asset_databases ALTER COLUMN use_ssl SET DEFAULT 1",
    "UPDATE asset_databases SET password_mask = IF(password_encrypted IS NULL, NULL, '••••••••'), ssh_password_mask = IF(ssh_password_encrypted IS NULL, NULL, '••••••••'), last_check_error = NULL, use_ssl = IF(env = 'PROD', 1, use_ssl)",
    "UPDATE asset_servers SET ssh_password_mask = IF(ssh_password_encrypted IS NULL, NULL, '••••••••'), panel_password_mask = IF(panel_password_encrypted IS NULL, NULL, '••••••••')",
    "UPDATE user_server_ssh_credentials SET ssh_password_mask = '••••••••'",
    "UPDATE asset_mini_programs SET app_secret_mask = IF(app_secret_encrypted IS NULL, NULL, '••••••••')",
    "UPDATE asset_cloud_accounts SET password_mask = IF(password_encrypted IS NULL, NULL, '••••••••'), api_access_key_sec_mask = IF(api_access_key_sec_enc IS NULL, NULL, '••••••••')",
    "UPDATE asset_database_query_logs SET sql_text = CONCAT('[', statement_type, '] 已脱敏'), error_message = NULL",
    "UPDATE asset_audit_logs SET detail = NULL WHERE target_type = 'DATABASE' AND action IN ('SQL_WRITE','TEST_CONNECTION','DICT_EXPORT')",
    "UPDATE operation_logs SET summary = NULL WHERE route LIKE '/api/assets/databases/%' AND method = 'GET'",
    "DELETE FROM role_permissions WHERE permission_code = 'asset:export_full'",
    "DELETE p FROM role_permissions p JOIN roles r ON r.id = p.role_id WHERE r.code = 'MEMBER' AND p.permission_code IN ('asset:database:query','asset:database:execute','asset:database:export')"
  ]
}
