package io.github.ramencoding.lampo

import org.junit.Assert.assertEquals
import org.junit.Test

/** L'importo scritto in sat o in euro: la richiesta è sempre in sat. */
class AmountTest {
    private val price = 80_000.0 // un euro sono 1.250 sat

    /** Batte i tasti uno alla volta in fondo al testo mostrato, come fa la tastiera; "<" cancella. */
    private fun Amount.keys(keys: String) = keys.fold(this) { now, key -> now.type(if (key == '<') now.shown.dropLast(1) else now.shown + key, price) }

    @Test fun `in sat contano solo le cifre`() {
        val a = Amount().keys("05,0.00")
        assertEquals("5.000", a.shown)
        assertEquals(5_000, a.sat)
        assertEquals("4,00 €", a.other(price))
        assertEquals("500", a.keys("<").shown)
    }

    @Test fun `in euro, con la virgola o con il punto`() {
        for (key in listOf(",", ".")) {
            val a = Amount(euro = true).keys("1234${key}567")
            assertEquals("1.234,56", a.shown)
            assertEquals(1_543_200, a.sat)
            assertEquals("1.543.200 sat", a.other(price))
        }
    }

    @Test fun `piu tasti arrivati insieme, o un importo incollato`() {
        val euro = Amount(euro = true)
        for (text in listOf("1234.5", "1234,5", "1.234,5")) assertEquals("1.234,5", euro.type(text, price).shown)
        assertEquals("12.345,6", euro.keys("1234").type("1.2345.6", price).shown)
        assertEquals("1.234,56", euro.keys("1234,5").type("1.234,56.", price).shown)
        assertEquals("12,50" to 15_625L, euro.type("12.50", price).let { it.shown to it.sat })
    }

    @Test fun `centesimi, zeri e cancellazioni`() {
        assertEquals("0,05" to 63L, Amount(euro = true).keys(",05").let { it.shown to it.sat })
        assertEquals("0,5" to 625L, Amount(euro = true).keys("0,5").let { it.shown to it.sat })
        assertEquals("5", Amount(euro = true).keys("05").shown)
        assertEquals("123", Amount(euro = true).keys("1234,5<<<").shown)
        assertEquals("" to 0L, Amount(euro = true).keys("1<").let { it.shown to it.sat })
    }

    @Test fun `cambiare unita e tornare indietro non perde un sat`() {
        val a = Amount().keys("12347")
        val b = a.flip(price)
        assertEquals("9,88", b.shown)
        assertEquals(12_347, b.sat)
        assertEquals(a, b.flip(price))
        assertEquals(Amount(euro = true), Amount().flip(price))
    }

    @Test fun `senza prezzo si resta in sat`() = assertEquals(Amount("100", 100), Amount("100", 100).flip(null))
}
