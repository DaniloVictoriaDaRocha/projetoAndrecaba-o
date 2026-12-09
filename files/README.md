# Catálogo Digital com Links de Afiliados

Frontend (HTML/CSS/JS), backend (Node.js + Express) e banco SQLite. Sem carrinho, checkout ou pagamento.

## Como rodar
1. Instale o Node.js 22.13 ou superior (usa o SQLite embutido, sem compilar nada).
2. Na pasta do projeto: `npm install` e depois `npm start`.
3. Catálogo: http://localhost:3000  |  Painel: http://localhost:3000/admin.html
4. Na primeira execução o terminal mostra o usuário e a senha do administrador.
   Para definir você mesmo: `ADMIN_USER=seuuser ADMIN_PASS=suasenha npm start` (na primeira vez).

## Como funciona
- O botão "Ver oferta" abre `/go/ID` em nova aba. O servidor registra o clique e redireciona para o link de afiliado salvo, sem alterá-lo.
- O painel mostra cliques por produto, mais acessados e total. Não há vendas nem comissões simuladas.
- O catálogo começa vazio, só com as categorias iniciais. Cadastre seus produtos reais pelo painel.

## Em produção
Use HTTPS (um proxy como Nginx ou Caddy) e adicione `Secure` ao cookie de sessão em server.js. Faça backup de `catalogo.db` e da pasta `public/uploads`.