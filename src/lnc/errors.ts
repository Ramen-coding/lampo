/** Dagli errori del nodo, in inglese, a un testo per l'utente. Vale per LNC e per NWC. */

export const NOT_CONNECTED = 'Nodo non collegato. Riprova tra qualche secondo.';
export const NO_ANSWER = 'Il nodo non risponde. Riprova tra qualche secondo.';

/** Errori di trasporto: il messaggio non dice se la richiesta è stata eseguita o no. */
export function isTransportError(raw: string): boolean {
  return /code = (Unavailable|DeadlineExceeded|Canceled)|\bEOF\b|context canceled|transport|connection|closing/i.test(raw);
}

export function nodeErrorText(raw: string): string {
  if (/already (been )?paid/i.test(raw)) return 'Questa fattura è già stata pagata.';
  if (/invoice (is |has )?expired|invoice not valid.*expired/i.test(raw)) {
    return 'Questa fattura è scaduta. Chiedine una nuova.';
  }
  if (/self-payment/i.test(raw)) return 'Questa fattura è del tuo stesso nodo: non puoi pagarla da qui.';
  if (/permission denied/i.test(raw)) {
    return 'La sessione LNC non ha il permesso per questa operazione. Creane una con permessi di amministratore.';
  }
  if (/not for current active network/i.test(raw)) return 'Questa fattura è di un’altra rete Bitcoin.';
  if (/checksum|bech32|invalid index of 1|invalid character|unknown prefix/i.test(raw)) {
    return 'Fattura non valida: controlla di averla copiata per intero.';
  }
  if (/starting up|not yet ready|wallet (is )?locked|in the process of starting/i.test(raw)) {
    return 'Il nodo si sta ancora avviando. Riprova tra poco.';
  }
  if (isTransportError(raw)) return 'Collegamento al nodo interrotto. Riprova tra qualche secondo.';
  return raw.replace(/^rpc error: code = \w+ desc = /, '');
}

/** Motivo per cui LND ha dato per fallito un pagamento: è un esito definitivo. */
export function failureText(reason: string): string {
  switch (reason) {
    case 'FAILURE_REASON_NO_ROUTE':
      return 'Nessun percorso trovato. Riprova tra poco.';
    case 'FAILURE_REASON_INSUFFICIENT_BALANCE':
      return 'Saldo insufficiente nei canali.';
    case 'FAILURE_REASON_TIMEOUT':
      return 'Tempo scaduto: il pagamento non è partito, puoi riprovare.';
    case 'FAILURE_REASON_INCORRECT_PAYMENT_DETAILS':
      return 'Fattura non valida o già pagata.';
    default:
      return 'Pagamento non riuscito.';
  }
}
