# Catálogo Digital com Links de Afiliados

Node.js + Express. Banco SQLite local (desenvolvimento) ou Turso (produção). As fotos ficam dentro do banco.

## Rodar no seu computador
1. Instale o Node.js 20 ou superior.
2. Abra o terminal **na pasta que tem o `package.json`**, rode `npm install` e depois `npm start` (ou `npm run dev` para reiniciar sozinho ao editar).
3. Catálogo: http://localhost:3000 | Painel: http://localhost:3000/admin.html
4. Para definir o login: `$env:ADMIN_USER="admin"; $env:ADMIN_PASS="sua-senha"; npm start` (PowerShell).

## Variáveis de ambiente (produção)
| Nome | Para quê |
|---|---|
| `TURSO_DATABASE_URL` | Endereço do banco no Turso (`libsql://...`) |
| `TURSO_AUTH_TOKEN` | Token do banco no Turso |
| `ADMIN_USER` | Usuário do painel (padrão: admin) |
| `ADMIN_PASS` | Senha do painel. Para trocar a senha, mude este valor e reinicie |

## Hospedar (Render + Turso)
Build Command: `npm install` | Start Command: `npm start`
Se o repositório tiver o projeto dentro de uma pasta (ex.: `files`), informe essa pasta em Root Directory.
