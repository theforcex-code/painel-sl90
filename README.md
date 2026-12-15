# Painel SL90

Painel de controle para a luz Neewer SL90 que roda no navegador e fala com a
luz direto por Bluetooth (Web Bluetooth), sem servidor e sem aplicativo.

- **Android e computador:** abra a página no Chrome ou no Edge.
- **iPhone e iPad:** o Safari não tem Web Bluetooth; use o app Bluefy.

## Como usar

1. Na luz, deixe a chave em **BT** e feche o app Neewer do celular.
2. Abra a página, toque em **Conectar** e escolha a luz (nome começando com `NW-`).
3. Se a luz usa o protocolo Infinity (o padrão), preencha uma vez o campo
   **Endereço** no rodapé com o endereço Bluetooth dela. Ele fica salvo só no
   aparelho.

No Chrome do Android, o menu **Instalar app** coloca o painel na tela inicial
e ele passa a abrir mesmo sem internet.

## Desenvolvimento

```
python serve.py        # http://localhost:8791
npm test               # testes do protocolo e da conexão
```

Os formatos dos pacotes vêm do projeto de código aberto NeewerLite-Python.
`tests/golden.json` guarda os bytes de referência usados nos testes.
