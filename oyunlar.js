// Ses kanalında oynanan kart oyunları: Blackjack ve Poker (Texas Hold'em).
// Kartları ve çipleri sadece sunucu bilir; her oyuncuya kendi görmesi gerekeni gönderir (view).
// Çip cüzdanı sunucudadır (üye kaydı). Masa el boyunca kimin ne kadar ortaya koyduğunu tutar; el bitince
// kazanç/kayıp tek seferde cüzdana işlenir (drain). Sunucu el ortasında yeniden başlarsa el geçersiz olur, kimse çip kaybetmez.
const crypto = require('crypto');

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = '23456789TJQKA';
const TURN_MS = Number(process.env.KULUBE_GAME_TURN_MS) || 30000;
const NEXT_MS = Number(process.env.KULUBE_GAME_NEXT_MS) || 7000;

function shuffle(d) { for (let i = d.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [d[i], d[j]] = [d[j], d[i]]; } return d; }
function newDeck(n = 1) {
  const d = [];
  for (let k = 0; k < n; k++) for (const s of SUITS) for (const r of RANKS) d.push(r + s);
  return shuffle(d);
}
const amountOk = (n) => Number.isInteger(n) && n > 0 && n <= 1e12;

// ---------------- Blackjack ----------------
const bjValue = (hand) => {
  let v = 0, aces = 0;
  for (const c of hand) { const r = c[0]; if (r === 'A') { v += 11; aces++; } else v += 'TJQK'.includes(r) ? 10 : Number(r); }
  while (v > 21 && aces) { v -= 10; aces--; }
  return v;
};
const isBJ = (hand) => hand.length === 2 && bjValue(hand) === 21;

class Blackjack {
  constructor({ wallet, now = Date.now }) {
    this.kind = 'blackjack'; this.wallet = wallet; this.now = now;
    this.seats = []; this.phase = 'bet'; this.dealer = []; this.shoe = []; this.turn = -1; this.deadline = 0; this.out = [];
  }
  seat(uid) { return this.seats.find((s) => s.uid === uid); }
  free(uid) { const s = this.seat(uid); return this.wallet(uid) - (s ? s.bet : 0); }
  busy() { return this.phase === 'play'; }
  sit(uid, name) {
    if (this.seat(uid)) return null;
    if (this.seats.length >= 7) return 'Masa dolu (en fazla 7 kişi).';
    this.seats.push({ uid, name, bet: 0, last: 50, hand: [], st: 'wait', result: '', net: 0 });
    return null;
  }
  leave(uid) {
    const i = this.seats.findIndex((s) => s.uid === uid);
    if (i < 0) return null;
    const s = this.seats[i];
    if (this.phase === 'play' && s.st === 'play') { // elin ortasında kalktı: eli olduğu gibi durur, el bitince sonucu işlenir
      s.left = true;
      if (i === this.turn) this.next(); else s.st = 'stand';
      return null;
    }
    if (this.phase === 'play' && s.bet) { s.left = true; return null; }
    this.seats.splice(i, 1);
    if (this.phase === 'play' && i < this.turn) this.turn--;
    return null;
  }
  newRound() { if (this.phase === 'done') { this.phase = 'bet'; this.dealer = []; for (const s of this.seats) { s.bet = 0; s.hand = []; s.st = 'wait'; s.result = ''; s.net = 0; } } }
  bet(uid, amount) {
    this.newRound();
    const s = this.seat(uid);
    if (!s) return 'Önce masaya otur.';
    if (this.phase !== 'bet') return 'El sürüyor, bitmesini bekle.';
    amount = Number(amount);
    if (!amountOk(amount) || amount < 10) return 'Bahis en az 10 çip olmalı.';
    if (amount > this.wallet(uid)) return 'Bu kadar çipin yok.';
    s.bet = amount; s.last = amount;
    return null;
  }
  deal(uid) {
    this.newRound();
    if (this.phase !== 'bet') return 'El zaten başladı.';
    const mine = this.seat(uid);
    if (!mine) return 'Önce masaya otur.';
    if (!mine.bet && mine.last >= 10 && mine.last <= this.wallet(uid)) mine.bet = mine.last; // dağıtan kişi bahis koymadıysa son bahsiyle oynar
    const playing = this.seats.filter((s) => s.bet > 0 && s.bet <= this.wallet(s.uid));
    if (!playing.length) return 'Önce bahis koy.';
    if (this.shoe.length < 60) this.shoe = newDeck(6);
    this.dealer = [this.shoe.pop(), this.shoe.pop()];
    for (const s of this.seats) {
      if (!playing.includes(s)) { s.bet = 0; s.st = 'out'; continue; }
      s.hand = [this.shoe.pop(), this.shoe.pop()];
      s.st = isBJ(s.hand) ? 'bj' : 'play';
    }
    this.phase = 'play';
    if (isBJ(this.dealer)) return this.settle(), null; // krupiye blackjack: el hemen biter
    this.turn = -1; this.next();
    return null;
  }
  act(uid, a) {
    if (this.phase !== 'play') return 'Şu an sıra kimsede değil.';
    const s = this.seats[this.turn];
    if (!s || s.uid !== uid) return 'Sıra sende değil.';
    if (a === 'hit') {
      s.hand.push(this.shoe.pop());
      const v = bjValue(s.hand);
      if (v > 21) { s.st = 'bust'; this.next(); } else if (v === 21) { s.st = 'stand'; this.next(); } else this.deadline = this.now() + TURN_MS;
    } else if (a === 'stand') { s.st = 'stand'; this.next(); }
    else if (a === 'double') {
      if (s.hand.length !== 2) return 'Sadece ilk iki kartta ikiye katlanır.';
      if (this.wallet(uid) < s.bet * 2) return 'İkiye katlamak için çipin yetmiyor.';
      s.bet *= 2; s.doubled = true; s.hand.push(this.shoe.pop());
      s.st = bjValue(s.hand) > 21 ? 'bust' : 'stand'; this.next();
    } else return 'Bilinmeyen hamle.';
    return null;
  }
  next() {
    for (let i = this.turn + 1; i < this.seats.length; i++) if (this.seats[i].st === 'play') { this.turn = i; this.deadline = this.now() + TURN_MS; return; }
    this.turn = -1;
    if (this.seats.some((s) => s.st === 'stand' || s.st === 'bj')) while (bjValue(this.dealer) < 17) this.dealer.push(this.shoe.pop());
    this.settle();
  }
  settle() {
    const d = bjValue(this.dealer), dbj = isBJ(this.dealer);
    for (const s of this.seats) {
      if (!s.bet || s.st === 'out') continue;
      const v = bjValue(s.hand);
      let net;
      if (s.st === 'bj') net = dbj ? 0 : Math.floor(s.bet * 1.5);
      else if (dbj) net = -s.bet;
      else if (s.st === 'bust' || v > 21) net = -s.bet;
      else if (d > 21 || v > d) net = s.bet;
      else net = v === d ? 0 : -s.bet;
      s.net = net;
      s.result = s.st === 'bj' && net > 0 ? 'Blackjack!' : s.st === 'bust' ? 'Battı' : net > 0 ? 'Kazandı' : net === 0 ? 'Berabere' : 'Kaybetti';
      this.out.push({ uid: s.uid, net });
    }
    this.phase = 'done'; this.turn = -1; this.deadline = 0;
    this.seats = this.seats.filter((s) => !s.left);
  }
  tick(t) {
    if (this.phase === 'play' && this.deadline && t > this.deadline) { const s = this.seats[this.turn]; if (s) { s.st = 'stand'; this.next(); return true; } }
    return false;
  }
  drain() { const o = this.out; this.out = []; return o; }
  view(uid) {
    const hide = this.phase === 'play';
    const cur = this.seats[this.turn];
    return {
      kind: this.kind, phase: this.phase, turn: cur ? cur.uid : null, deadline: this.deadline,
      dealer: hide ? [this.dealer[0], '??'] : this.dealer, dealerValue: hide ? (this.dealer[0] ? bjValue([this.dealer[0]]) : 0) : bjValue(this.dealer),
      seats: this.seats.map((s) => ({ uid: s.uid, name: s.name, bet: s.bet, last: s.last, hand: s.hand, value: s.hand.length ? bjValue(s.hand) : 0, st: s.st, result: s.result, net: s.net })),
      me: { seated: !!this.seat(uid), free: this.free(uid), canDouble: !!cur && cur.uid === uid && cur.hand.length === 2 && this.wallet(uid) >= cur.bet * 2 },
    };
  }
}

// ---------------- Poker (Texas Hold'em, limitsiz) ----------------
const rv = (c) => RANKS.indexOf(c[0]) + 2;
function score5(cards) {
  const r = cards.map(rv).sort((a, b) => b - a);
  const flush = cards.every((c) => c[1] === cards[0][1]);
  const uniq = [...new Set(r)];
  let straight = 0;
  if (uniq.length === 5) { if (r[0] - r[4] === 4) straight = r[0]; else if (r[0] === 14 && r[1] === 5) straight = 5; }
  const cnt = {}; for (const x of r) cnt[x] = (cnt[x] || 0) + 1;
  const g = Object.entries(cnt).map(([k, n]) => [n, Number(k)]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const kick = g.map((x) => x[1]);
  if (straight && flush) return [8, straight];
  if (g[0][0] === 4) return [7, ...kick];
  if (g[0][0] === 3 && g[1][0] === 2) return [6, ...kick];
  if (flush) return [5, ...r];
  if (straight) return [4, straight];
  if (g[0][0] === 3) return [3, ...kick];
  if (g[0][0] === 2 && g[1][0] === 2) return [2, ...kick];
  if (g[0][0] === 2) return [1, ...kick];
  return [0, ...r];
}
const cmp = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; } return 0; };
function best7(cards) {
  let best = null, hand = null;
  for (let a = 0; a < cards.length; a++) for (let b = a + 1; b < cards.length; b++) {
    const five = cards.filter((_, i) => i !== a && i !== b);
    const s = score5(five);
    if (!best || cmp(s, best) > 0) { best = s; hand = five; }
  }
  return { score: best, hand };
}
const HAND_TR = ['Yüksek kart', 'Bir çift', 'İki çift', 'Üçlü', 'Kent', 'Renk', 'Ful', 'Kare', 'Sıralı renk'];
const handName = (s) => (s[0] === 8 && s[1] === 14 ? 'Floş royal' : HAND_TR[s[0]]);

class Poker {
  constructor({ wallet, now = Date.now, sb = 10, bb = 20 }) {
    this.kind = 'poker'; this.wallet = wallet; this.now = now; this.sb = sb; this.bb = bb;
    this.seats = []; this.phase = 'wait'; this.board = []; this.deck = []; this.button = -1; this.turn = -1; this.deadline = 0;
    this.curBet = 0; this.minRaise = bb; this.results = null; this.out = [];
  }
  seat(uid) { return this.seats.find((s) => s.uid === uid); }
  stack(s) { return this.wallet(s.uid) - s.total; }
  busy() { return ['pre', 'flop', 'turn', 'river'].includes(this.phase); }
  sit(uid, name) {
    if (this.seat(uid)) return null;
    if (this.seats.length >= 8) return 'Masa dolu (en fazla 8 kişi).';
    if (this.wallet(uid) < this.bb) return 'Oturmak için en az ' + this.bb + ' çipin olmalı.';
    this.seats.push({ uid, name, hole: [], bet: 0, total: 0, st: 'out', acted: false });
    return null;
  }
  leave(uid) {
    const i = this.seats.findIndex((s) => s.uid === uid);
    if (i < 0) return null;
    const s = this.seats[i];
    if (this.busy() && (s.st === 'in' || s.st === 'allin')) { // elin ortasında kalktı: elini bırakır, koyduğu çip ortada kalır
      s.left = true;
      if (s.st === 'in') { s.st = 'fold'; if (i === this.turn) this.advance(); else this.checkEnd(); }
      return null;
    }
    if (this.busy() && s.total) { s.left = true; return null; }
    this.seats.splice(i, 1);
    if (i < this.button) this.button--;
    if (i < this.turn) this.turn--;
    return null;
  }
  nextIdx(from, ok) { const n = this.seats.length; for (let k = 1; k <= n; k++) { const i = (from + k + n) % n; if (ok(this.seats[i])) return i; } return -1; }
  start(uid) {
    if (this.busy()) return 'El zaten sürüyor.';
    if (uid && !this.seat(uid)) return 'Önce masaya otur.';
    this.seats = this.seats.filter((s) => !s.left);
    const ok = (s) => this.wallet(s.uid) >= this.bb;
    if (this.seats.filter(ok).length < 2) { this.phase = 'wait'; return 'Başlamak için en az 2 oyuncu (her birinde en az ' + this.bb + ' çip) gerekir.'; }
    this.deck = newDeck(1); this.board = []; this.results = null;
    for (const s of this.seats) { s.hole = []; s.bet = 0; s.total = 0; s.acted = false; s.st = ok(s) ? 'in' : 'out'; }
    const live = (s) => s.st === 'in';
    this.button = this.nextIdx(this.button, live);
    const heads = this.seats.filter(live).length === 2;
    const sbI = heads ? this.button : this.nextIdx(this.button, live), bbI = this.nextIdx(sbI, live);
    this.put(this.seats[sbI], this.sb); this.put(this.seats[bbI], this.bb);
    for (let k = 0; k < 2; k++) for (const s of this.seats) if (s.st !== 'out') s.hole.push(this.deck.pop());
    this.curBet = this.bb; this.minRaise = this.bb; this.phase = 'pre';
    this.turn = bbI; this.advance(true);
    return null;
  }
  put(s, amt) {
    amt = Math.max(0, Math.min(amt, this.stack(s)));
    s.bet += amt; s.total += amt;
    if (this.stack(s) === 0) s.st = 'allin';
  }
  act(uid, a, amount) {
    if (!this.busy()) return 'Şu an el oynanmıyor.';
    const s = this.seats[this.turn];
    if (!s || s.uid !== uid) return 'Sıra sende değil.';
    const toCall = this.curBet - s.bet;
    if (a === 'fold') s.st = 'fold';
    else if (a === 'check') { if (toCall > 0) return 'Ortada bahis var; görmen ya da çekilmen gerek.'; }
    else if (a === 'call') { if (toCall <= 0) return 'Görülecek bahis yok, kontrol et.'; this.put(s, toCall); }
    else if (a === 'raise' || a === 'allin') {
      const to = a === 'allin' ? s.bet + this.stack(s) : Number(amount);
      if (a === 'allin' && to <= this.curBet) { this.put(s, this.stack(s)); s.acted = true; this.advance(); return null; } // çipi bahsi karşılamaya yetmiyor: elindekinin hepsiyle görür
      if (!Number.isInteger(to) || to <= this.curBet) return 'Artırma, ortadaki bahisten (' + this.curBet + ') fazla olmalı.';
      const all = to - s.bet >= this.stack(s);
      if (!all && to < this.curBet + this.minRaise) return 'En az ' + (this.curBet + this.minRaise) + ' yapmalısın.';
      this.put(s, to - s.bet);
      if (s.bet > this.curBet) {
        if (s.bet - this.curBet >= this.minRaise) { this.minRaise = s.bet - this.curBet; for (const o of this.seats) if (o !== s && o.st === 'in') o.acted = false; }
        else for (const o of this.seats) if (o !== s && o.st === 'in' && o.bet < s.bet) o.acted = false; // eksik hepsi: sadece görmeleri gerekir
        this.curBet = s.bet;
      }
    } else return 'Bilinmeyen hamle.';
    s.acted = true;
    this.advance();
    return null;
  }
  checkEnd() {
    const alive = this.seats.filter((s) => s.st === 'in' || s.st === 'allin');
    if (alive.length === 1) { this.finish([{ s: alive[0] }], true); return true; }
    return false;
  }
  advance(first) {
    if (this.checkEnd()) return;
    const need = (s) => s.st === 'in' && (!s.acted || s.bet < this.curBet);
    if (!this.seats.some(need)) return this.street();
    // Herkes hepsini koymuş, tek kişi kalmış ve o da bahsi karşılamış: oynayacak kimse yok
    this.turn = this.nextIdx(this.turn, need);
    this.deadline = this.now() + TURN_MS;
    void first;
  }
  street() {
    for (const s of this.seats) { s.bet = 0; s.acted = false; }
    this.curBet = 0; this.minRaise = this.bb;
    const order = { pre: 'flop', flop: 'turn', turn: 'river', river: 'show' };
    this.phase = order[this.phase];
    if (this.phase === 'flop') this.board.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
    else if (this.phase === 'turn' || this.phase === 'river') this.board.push(this.deck.pop());
    if (this.phase === 'show') return this.showdown();
    if (this.seats.filter((s) => s.st === 'in').length < 2) return this.street(); // kalanlar hepsini koymuş: kartlar açılır
    this.turn = this.nextIdx(this.button, (s) => s.st === 'in');
    this.deadline = this.now() + TURN_MS;
  }
  showdown() {
    const alive = this.seats.filter((s) => s.st === 'in' || s.st === 'allin').map((s) => ({ s, ...best7([...s.hole, ...this.board]) }));
    this.finish(alive, false);
  }
  finish(alive, uncontested) {
    const win = new Map();
    const levels = [...new Set(this.seats.map((s) => s.total).filter((x) => x > 0))].sort((a, b) => a - b);
    let prev = 0;
    for (const lv of levels) {
      const pot = this.seats.reduce((n, s) => n + Math.max(0, Math.min(s.total, lv) - prev), 0);
      let elig = alive.filter((x) => x.s.total >= lv);
      if (!elig.length) elig = alive; // (olmamalı) para kaybolmasın
      let winners = elig;
      if (!uncontested) { const top = elig.reduce((b, x) => (!b || cmp(x.score, b) > 0 ? x.score : b), null); winners = elig.filter((x) => cmp(x.score, top) === 0); }
      const share = Math.floor(pot / winners.length);
      let rest = pot - share * winners.length;
      for (const w of winners) { win.set(w.s.uid, (win.get(w.s.uid) || 0) + share + (rest > 0 ? 1 : 0)); if (rest > 0) rest--; }
      prev = lv;
    }
    this.results = {
      uncontested,
      hands: uncontested ? [] : alive.map((x) => ({ uid: x.s.uid, name: handName(x.score), cards: x.hand })),
      wins: [...win.entries()].map(([uid, n]) => ({ uid, name: this.seat(uid).name, amount: n })),
    };
    for (const s of this.seats) if (s.total || win.get(s.uid)) this.out.push({ uid: s.uid, net: (win.get(s.uid) || 0) - s.total });
    this.revealed = !uncontested;
    this.phase = 'done'; this.turn = -1; this.deadline = this.now() + NEXT_MS;
  }
  tick(t) {
    if (!this.deadline || t <= this.deadline) return false;
    if (this.busy()) { const s = this.seats[this.turn]; if (!s) return false; this.act(s.uid, this.curBet > s.bet ? 'fold' : 'check'); return true; }
    if (this.phase === 'done') { // kazanç cüzdana işlendikten sonra (drain) sıradaki el kendiliğinden başlar
      for (const s of this.seats) s.total = 0;
      this.deadline = 0;
      if (this.start(null)) this.phase = 'wait';
      return true;
    }
    return false;
  }
  drain() { const o = this.out; this.out = []; for (const x of o) { const s = this.seat(x.uid); if (s) s.total = 0; } return o; }
  view(uid) {
    const cur = this.seats[this.turn], me = this.seat(uid);
    const show = (s) => s.uid === uid || (this.phase === 'done' && this.revealed && (s.st === 'in' || s.st === 'allin'));
    return {
      kind: this.kind, phase: this.phase, turn: cur ? cur.uid : null, deadline: this.deadline, board: this.board, sb: this.sb, bb: this.bb,
      pot: this.seats.reduce((n, s) => n + s.total, 0), button: this.seats[this.button] ? this.seats[this.button].uid : null, results: this.results,
      seats: this.seats.map((s) => ({ uid: s.uid, name: s.name, bet: s.bet, st: s.st, stack: this.stack(s), cards: s.hole.length ? (show(s) ? s.hole : s.hole.map(() => '??')) : [] })),
      me: { seated: !!me, free: me ? this.stack(me) : this.wallet(uid), toCall: me && cur === me ? Math.min(this.curBet - me.bet, this.stack(me)) : 0, minTo: this.curBet + this.minRaise, curBet: this.curBet, myBet: me ? me.bet : 0 },
    };
  }
}

// ---------------- 101 Okey ----------------
// 106 taş: 4 renk (r kırmızı, k siyah, b mavi, y sarı) × 1–13 × 2 + 2 sahte okey (c:'f').
// Gösterge taşının bir üstü (aynı renk, 13'ten sonra 1) okeydir: her taşın yerine geçer. Sahte okey, okeyin kendi değeri olarak sayılır.
// El açmak: perlerin toplamı en az 101 ya da en az 5 çift. Açan, sonraki turlardan itibaren masadaki perlere taş işleyebilir.
// Önceki oyuncunun attığı taşı alan, o taşı aynı el kullanmak zorunda (kullanamazsa geri koyar, ortadan çeker).
// Çip: herkes giriş çipi koyar; elini ilk bitiren hepsini alır. Orta biterse en az cezalı kazanır (açmayan 202, açan elinde kalanların toplamı, çiftle açan ×2).
const OK_COLORS = ['r', 'k', 'b', 'y'];
const OKEY_TURN_MS = Number(process.env.KULUBE_OKEY_TURN_MS) || 60000;
function okeyTiles() {
  const t = []; let id = 0;
  for (let k = 0; k < 2; k++) for (const c of OK_COLORS) for (let n = 1; n <= 13; n++) t.push({ id: ++id, c, n });
  t.push({ id: ++id, c: 'f', n: 0 }, { id: ++id, c: 'f', n: 0 });
  return shuffle(t);
}
const isWild = (t, ok) => t.c === ok.c && t.n === ok.n;
const eff = (t, ok) => (t.c === 'f' ? { c: ok.c, n: ok.n, w: false } : isWild(t, ok) ? { w: true } : { c: t.c, n: t.n, w: false });
const tileVal = (t, ok) => (t.c === 'f' ? ok.n : t.n);
// Per kontrolü: aynı renkte sıralı (12-13-1 olur) ya da aynı sayıda farklı renkler (3–4). En yüksek değerli yorumu seçer, taşları sıraya dizer.
function analyzeMeld(tiles, ok) {
  if (tiles.length < 3) return { err: 'Bir per en az 3 taş olmalı.' };
  const e = tiles.map((t) => ({ t, ...eff(t, ok) }));
  const wilds = e.filter((x) => x.w), norm = e.filter((x) => !x.w);
  if (!norm.length) return { err: 'Per sadece okeylerden oluşamaz.' };
  const opts = [];
  if (tiles.length <= 4 && norm.every((x) => x.n === norm[0].n) && new Set(norm.map((x) => x.c)).size === norm.length)
    opts.push({ kind: 'set', value: norm[0].n * tiles.length, num: norm[0].n, colors: norm.map((x) => x.c), order: [...norm.map((x) => x.t), ...wilds.map((x) => x.t)] });
  if (norm.every((x) => x.c === norm[0].c)) {
    for (const high of [false, true]) {
      if (high && !norm.some((x) => x.n === 1)) continue;
      const vals = norm.map((x) => ({ v: high && x.n === 1 ? 14 : x.n, t: x.t })).sort((a, b) => a.v - b.v);
      if (new Set(vals.map((x) => x.v)).size !== vals.length) continue;
      let from = vals[0].v, to = vals[vals.length - 1].v, extra = wilds.length - (to - from + 1 - vals.length);
      if (extra < 0) continue;
      while (extra > 0 && to < 14 && !(from === 1 && to === 13)) { to++; extra--; }
      while (extra > 0 && from > 1) { from--; extra--; }
      if (extra > 0 || (from === 1 && to === 14)) continue;
      const w = wilds.map((x) => x.t), order = [];
      let value = 0;
      for (let v = from; v <= to; v++) { const hit = vals.find((x) => x.v === v); order.push(hit ? hit.t : w.pop()); value += v === 14 ? 1 : v; }
      opts.push({ kind: 'run', value, order, from, color: norm[0].c });
    }
  }
  if (!opts.length) return { err: 'Bu taşlar per olmuyor: aynı renkte sıralı en az 3 taş ya da aynı sayıda farklı renkte 3–4 taş olmalı.' };
  return opts.sort((a, b) => b.value - a.value)[0];
}
function isPair(tiles, ok) {
  if (tiles.length !== 2) return false;
  const [a, b] = tiles.map((t) => eff(t, ok));
  return a.w || b.w || (a.c === b.c && a.n === b.n);
}

class Okey {
  constructor({ wallet, now = Date.now }) {
    this.kind = 'okey'; this.wallet = wallet; this.now = now;
    this.seats = []; this.phase = 'wait'; this.pile = []; this.melds = []; this.turn = -1; this.step = ''; this.deadline = 0;
    this.match = null; this.indicator = null; this.ok = null; this.turnNo = 0; this.lastDiscard = null; this.results = null; this.out = []; this.dealer = -1; this.meldId = 0;
    this.took = null; this.tookFrom = null; this.noTake = false; this.drawn = null;
  }
  seat(uid) { return this.seats.find((s) => s.uid === uid); }
  busy() { return this.phase === 'play'; }
  active() { return this.seats.filter((s) => s.playing && !s.left); }
  nextIdx(from, ok) { const n = this.seats.length; for (let k = 1; k <= n; k++) { const i = (from + k + n) % n; if (ok(this.seats[i])) return i; } return -1; }
  sit(uid, name) {
    const ex = this.seat(uid);
    if (ex) { if (ex.left && !this.busy()) ex.left = false; return ex.left ? 'El sürüyor; bitince tekrar oturabilirsin.' : null; } // elin ortasında kalkan, el bitince geri oturabilir
    if (this.busy()) return 'El sürüyor; bitince oturabilirsin.';
    if (this.seats.length >= 4) return 'Masa dolu (en fazla 4 kişi).';
    this.seats.push({ uid, name, hand: [], opened: 0, pairs: false, openedTurn: -1, discards: [], playing: false, left: false, fines: 0, penPts: 0, gave: 0, okFines: 0 });
    return null;
  }
  leave(uid) {
    const i = this.seats.findIndex((s) => s.uid === uid);
    if (i < 0) return null;
    const s = this.seats[i];
    if (this.busy() && s.playing) { // elin ortasında kalktı: o el 202 ceza yazılır, el kalanlarla sürer
      s.left = true; s.hand = [];
      if (this.active().length < 2) { this.finish(null, 'left'); return null; }
      if (i === this.turn) this.next();
      return null;
    }
    this.seats.splice(i, 1);
    if (i < this.turn) this.turn--;
    if (i <= this.dealer) this.dealer--;
    return null;
  }
  // Maç: el sayısını oyuncular seçer (n). Maç sürerken "başlat" bir sonraki eli dağıtır; eller bitince yeni maç başlar.
  start(uid, n) {
    if (this.busy()) return 'El zaten sürüyor.';
    if (uid && !this.seat(uid)) return 'Önce masaya otur.';
    this.seats = this.seats.filter((s) => !s.left);
    const ready = this.seats;
    if (ready.length < 2) return 'Başlamak için en az 2 oyuncu gerekir.';
    if (!this.match || this.match.played >= this.match.hands) {
      const hands = Math.floor(Number(n));
      if (!(hands >= 1 && hands <= 50)) return 'El sayısı 1 ile 50 arasında olmalı.';
      this.match = { hands, played: 0, rows: [] };
    }
    for (const s of ready) if (!this.match.rows.some((r) => r.uid === s.uid)) this.match.rows.push({ uid: s.uid, name: s.name, scores: [] });
    const tiles = okeyTiles();
    this.indicator = tiles.splice(tiles.findIndex((t) => t.c !== 'f'), 1)[0];
    this.ok = { c: this.indicator.c, n: this.indicator.n === 13 ? 1 : this.indicator.n + 1 };
    for (const s of this.seats) { s.playing = true; s.hand = []; s.opened = 0; s.pairs = false; s.openedTurn = -1; s.discards = []; s.fines = 0; s.penPts = 0; s.gave = 0; s.okFines = 0; }
    this.lastFine = null;
    this.dealer = this.nextIdx(this.dealer, (s) => s.playing);
    for (let k = 0, i = this.dealer; k < ready.length; k++, i = this.nextIdx(i, (s) => s.playing)) this.seats[i].hand = tiles.splice(0, i === this.dealer ? 22 : 21);
    this.pile = tiles; this.melds = []; this.results = null; this.lastDiscard = null;
    this.phase = 'play'; this.turn = this.dealer; this.step = 'play'; this.turnNo = 1; // ilk oyuncu 22 taşla başlar, çekmeden atar
    this.took = null; this.tookFrom = null; this.noTake = false; this.drawn = null; this.deadline = this.now() + OKEY_TURN_MS;
    return null;
  }  next() {
    if (!this.pile.length) return this.finish(null, 'pile');
    this.turn = this.nextIdx(this.turn, (s) => s.playing && !s.left);
    if (this.lastFine && this.lastFine.turnNo < this.turnNo) this.lastFine = null; // ceza notu bir tur görünür
    this.turnNo++; this.step = 'draw'; this.took = null; this.tookFrom = null; this.noTake = false; this.drawn = null;
    this.deadline = this.now() + OKEY_TURN_MS;
  }
  act(uid, a, _amount, p) {
    p = p && typeof p === 'object' ? p : {};
    if (!this.busy()) return 'Şu an oyun oynanmıyor.';
    const s = this.seats[this.turn];
    if (!s || s.uid !== uid) return 'Sıra sende değil.';
    const ok = this.ok;
    const pick = (list) => {
      list = Array.isArray(list) ? list.map(Number) : [];
      if (!list.length || new Set(list).size !== list.length) return null;
      const out = list.map((id) => s.hand.find((t) => t.id === id));
      return out.every(Boolean) ? out : null;
    };
    const remove = (tiles) => { s.hand = s.hand.filter((t) => !tiles.includes(t)); };
    if (a === 'draw') {
      if (this.step !== 'draw') return 'Bu el zaten taş aldın.';
      if (p.from === 'discard') {
        if (this.noTake) return 'O taşı geri koydun; ortadan çekmelisin.';
        const d = this.lastDiscard;
        if (!d) return 'Alınacak taş yok.';
        const owner = this.seat(d.uid);
        if (owner && owner.discards[owner.discards.length - 1] === d.tile) owner.discards.pop();
        s.hand.push(d.tile); this.took = d.tile; this.tookFrom = d.uid; this.lastDiscard = null;
      } else {
        if (!this.pile.length) { this.finish(null, 'pile'); return null; }
        const t = this.pile.pop(); s.hand.push(t); this.drawn = t;
      }
      this.step = 'play';
      return null;
    }
    if (this.step !== 'play') return 'Önce ortadan ya da önceki oyuncudan taş al.';
    if (a === 'undo') {
      if (!this.took || !s.hand.includes(this.took)) return 'Geri koyulacak taş yok.';
      remove([this.took]);
      const owner = this.seat(this.tookFrom);
      if (owner) owner.discards.push(this.took);
      this.lastDiscard = { uid: this.tookFrom, tile: this.took };
      this.took = null; this.tookFrom = null; this.noTake = true; this.step = 'draw';
      return null;
    }
    if (a === 'open') {
      if (s.opened) return 'Elini zaten açtın.';
      const groups = (Array.isArray(p.melds) ? p.melds : []).slice(0, 30);
      if (!groups.length) return 'Açmak için per ayır.';
      const tiles = pick(groups.flat());
      if (!tiles) return 'Seçilen taşlar elinde yok.';
      if (tiles.length >= s.hand.length) return 'Elinde atmak için en az bir taş kalmalı.';
      const tg = groups.map((g) => g.map((id) => s.hand.find((t) => t.id === Number(id))));
      let made;
      if (tg.every((g) => g.length === 2)) {
        if (tg.length < 5) return 'Çiftle açmak için en az 5 çift gerekir (şu an ' + tg.length + ').';
        if (!tg.every((g) => isPair(g, ok))) return 'Çiftlerden biri geçersiz: aynı iki taş olmalı.';
        s.pairs = true; s.opened = tg.length;
        made = tg.map((g) => ({ tiles: g, pair: true }));
      } else {
        const res = tg.map((g) => analyzeMeld(g, ok)), bad = res.find((r) => r.err);
        if (bad) return bad.err;
        const sum = res.reduce((n, r) => n + r.value, 0);
        if (sum < 101) return 'Açmak için en az 101 gerekir; ayırdığın perler ' + sum + ' ediyor.';
        s.opened = sum;
        made = res.map((r) => ({ tiles: r.order, pair: false }));
      }
      for (const m of made) this.melds.push({ id: ++this.meldId, uid: s.uid, by: {}, ...m });
      remove(tiles); s.openedTurn = this.turnNo;
      // Başkasının attığı taşı alıp onunla açtı: taşı atan ceza yer (seride taş değerinin 10, çiftte 20 katı puan)
      const giver = this.took && tiles.includes(this.took) && this.seat(this.tookFrom);
      if (giver && giver !== s) {
        const points = tileVal(this.took, ok) * (s.pairs ? 20 : 10);
        giver.penPts += points; giver.gave++;
        this.lastFine = { uid: giver.uid, name: giver.name, points, by: s.name, why: 'took', turnNo: this.turnNo };
      }
      return null;
    }
    if (a === 'meld') {
      if (!s.opened) return 'Önce elini açmalısın (101 ya da 5 çift).';
      const tiles = pick(p.tiles);
      if (!tiles) return 'Seçilen taşlar elinde yok.';
      if (tiles.length >= s.hand.length) return 'Elinde atmak için en az bir taş kalmalı.';
      if (tiles.length === 2) {
        if (!s.pairs) return 'Çift koymak için elini çiftle açmış olmalısın.';
        if (!isPair(tiles, ok)) return 'Geçersiz çift: aynı iki taş olmalı.';
        this.melds.push({ id: ++this.meldId, uid: s.uid, by: {}, tiles, pair: true });
      } else {
        const r = analyzeMeld(tiles, ok);
        if (r.err) return r.err;
        this.melds.push({ id: ++this.meldId, uid: s.uid, by: {}, tiles: r.order, pair: false });
      }
      remove(tiles);
      return null;
    }
    if (a === 'add') {
      if (!s.opened) return 'Masadaki perlere taş işlemek için önce elini açmalısın.';
      if (s.openedTurn === this.turnNo) return 'Elini açtığın turda taş işlenmez; bir sonraki turda işleyebilirsin.';
      const m = this.melds.find((x) => x.id === Number(p.meld));
      if (!m) return 'Per bulunamadı.';
      if (m.pair) return 'Çiftlere taş eklenmez.';
      const tiles = pick(p.tiles);
      if (!tiles) return 'Seçilen taşlar elinde yok.';
      if (tiles.length >= s.hand.length) return 'Elinde atmak için en az bir taş kalmalı.';
      const r = analyzeMeld([...m.tiles, ...tiles], ok);
      if (r.err) return 'Bu taş o pere uymuyor.';
      m.by = m.by || {}; for (const x of tiles) if (isWild(x, ok)) m.by[x.id] = s.uid; // okeyi işleyen kişi
      m.tiles = r.order; remove(tiles);
      return null;
    }
    if (a === 'swap') { // masadaki perdeki okeyin yerine geçtiği gerçek taşı koyup okeyi alır
      if (!s.opened) return 'Masadaki okeyi almak için önce elini açmalısın.';
      if (s.openedTurn === this.turnNo) return 'Elini açtığın turda okey alınmaz; bir sonraki turda alabilirsin.';
      const m = this.melds.find((x) => x.id === Number(p.meld));
      if (!m || m.pair) return 'Bu perde alınacak okey yok.';
      const t = s.hand.find((x) => x.id === Number(p.tile));
      if (!t) return 'Okeyin yerine koymak için elinden bir taş seç.';
      const te = eff(t, ok);
      if (te.w) return 'Okeyin yerine okey konmaz.';
      const cur = analyzeMeld(m.tiles, ok);
      const idx = m.tiles.findIndex((x, i) => {
        if (!isWild(x, ok)) return false;
        if (cur.kind === 'run') { const v = cur.from + i; return te.c === cur.color && te.n === (v === 14 ? 1 : v); }
        return te.n === cur.num && !cur.colors.includes(te.c) && !(m.tiles.some((y) => !isWild(y, ok) && eff(y, ok).c === te.c));
      });
      if (idx < 0) return 'Bu taş o perdeki okeyin yerini tutmuyor.';
      const w = m.tiles[idx], tiles = m.tiles.slice();
      tiles[idx] = t;
      const r = analyzeMeld(tiles, ok);
      if (r.err) return 'Bu taş o perdeki okeyin yerini tutmuyor.';
      m.tiles = r.order; remove([t]); s.hand.push(w);
      // Okeyi pere koyan 101 ceza yer (kendi perindeki okeyi kendisi alırsa ceza yok)
      const placer = this.seat((m.by && m.by[w.id]) || m.uid);
      if (m.by) delete m.by[w.id];
      if (placer && placer !== s) {
        placer.okFines++;
        this.lastFine = { uid: placer.uid, name: placer.name, points: 101, by: s.name, why: 'okey', turnNo: this.turnNo };
      }
      return null;
    }
    if (a === 'discard') {
      const t = s.hand.find((x) => x.id === Number(p.tile));
      if (!t) return 'Atmak için elinden bir taş seç.';
      if (this.took && s.hand.includes(this.took)) return 'Önceki oyuncudan aldığın taşı bu el kullanmalısın (per açarak ya da işleyerek). Kullanamıyorsan "Geri koy"a bas.';
      const islek = s.hand.length > 1 && this.islek(t);
      remove([t]); s.discards.push(t); this.lastDiscard = { uid: s.uid, tile: t };
      if (!s.hand.length) { this.finish(s, 'win', isWild(t, ok), s.openedTurn === this.turnNo); return null; }
      if (islek) { // işlek taş attı: 101 ceza
        s.fines++;
        this.lastFine = { uid: s.uid, name: s.name, points: 101, why: 'islek', turnNo: this.turnNo };
      }
      this.next();
      return null;
    }
    return 'Bilinmeyen hamle.';
  }
  // Elde kalan ceza: açmayan 202, açan elindeki taşların toplamı (çiftle açan ×2); kalkan 202
  base(s) { return s.left || !s.opened ? 202 : s.hand.reduce((n, t) => n + tileVal(t, this.ok), 0) * (s.pairs ? 2 : 1); }
  extra(s) { return 101 * ((s.fines || 0) + (s.okFines || 0)) + (s.penPts || 0); } // işlek taş 101, aldırıp açtırma 10×/20× taş
  // İşlek taş: masadaki bir pere işlenebilen taş (okey hariç)
  islek(t) { return !isWild(t, this.ok) && this.melds.some((m) => !m.pair && !analyzeMeld([...m.tiles, t], this.ok).err); }
  // El sonu puanları: biten −101 (okey atarak ×2, elden ×2). Diğerlerinin elde kalan cezası, biten okey atarak / elden / çiftle bitirdiyse ×2'şer katlanır.
  // Cezalar (işlek, aldırma) katlanmadan eklenir. Orta biterse ya da herkes kalkarsa kimseden 101 silinmez.
  finish(w, why, okeyFinish, handFinish) {
    const players = this.seats.filter((s) => s.playing);
    const win = w ? (okeyFinish ? 2 : 1) * (handFinish ? 2 : 1) : 0;
    const mult = w ? win * (w.pairs ? 2 : 1) : 1;
    const hand = players.map((s) => {
      const base = s === w ? -101 * win : this.base(s) * mult, extra = this.extra(s);
      const parts = [s === w ? 'bitirdi ' + base : (s.left ? 'kalktı ' : !s.opened ? 'açmadı ' : 'elde ') + base];
      if (s.fines) parts.push('işlek ' + 101 * s.fines);
      if (s.penPts) parts.push('aldırma ' + s.penPts);
      if (s.okFines) parts.push('okey aldırma ' + 101 * s.okFines);
      return { uid: s.uid, name: s.name, score: base + extra, detail: parts.join(' + ') };
    });
    const m = this.match, k = m.played;
    for (const h of hand) { let r = m.rows.find((x) => x.uid === h.uid); if (!r) m.rows.push(r = { uid: h.uid, name: h.name, scores: [] }); r.scores[k] = h.score; }
    m.played++;
    const totals = m.rows.map((r) => ({ uid: r.uid, name: r.name, total: r.scores.reduce((n, x) => n + (x || 0), 0) }));
    const over = m.played >= m.hands, best = Math.min(...totals.map((x) => x.total));
    this.results = {
      why, okey: !!okeyFinish, hand: !!handFinish, pairs: !!(w && w.pairs), mult, no: k + 1,
      winner: w ? { uid: w.uid, name: w.name } : null, scores: hand,
      over, champions: over ? totals.filter((x) => x.total === best).map((x) => x.name) : [],
      hands: players.filter((s) => !s.left && s.hand.length).map((s) => ({ uid: s.uid, name: s.name, tiles: s.hand })),
    };
    this.phase = 'done'; this.turn = -1; this.step = ''; this.deadline = 0;
  }  tick(t) {
    if (!this.busy() || !this.deadline || t <= this.deadline) return false;
    const s = this.seats[this.turn];
    if (!s) return false;
    // süre doldu: aldığı taşı geri koyar, ortadan çeker, çektiğini (yoksa son taşını) atar
    if (this.took && s.hand.includes(this.took)) this.act(s.uid, 'undo');
    if (this.step === 'draw') { this.act(s.uid, 'draw', 0, { from: 'pile' }); if (!this.busy()) return true; }
    const d = this.drawn && s.hand.includes(this.drawn) ? this.drawn : s.hand[s.hand.length - 1];
    this.act(s.uid, 'discard', 0, { tile: d.id });
    return true;
  }
  drain() { return []; } // okey çipsiz, puanla oynanır
  // Açmadan önce ayrılan perlerin ön kontrolü (arayüz değeri gösterir)
  check(uid, melds) {
    const s = this.seat(uid);
    if (!s || !this.ok) return [];
    return (Array.isArray(melds) ? melds : []).slice(0, 30).map((g) => {
      const tiles = (Array.isArray(g) ? g : []).map((id) => s.hand.find((t) => t.id === Number(id)));
      if (!tiles.length || !tiles.every(Boolean)) return { err: 'Taş elinde yok.' };
      if (tiles.length === 2) return isPair(tiles, this.ok) ? { kind: 'pair', value: 0 } : { err: 'Geçersiz çift.' };
      const r = analyzeMeld(tiles, this.ok);
      return r.err ? { err: r.err } : { kind: r.kind, value: r.value };
    });
  }
  view(uid) {
    const me = this.seat(uid), cur = this.seats[this.turn], mine = !!me && cur === me;
    return {
      kind: this.kind, phase: this.phase, turn: cur ? cur.uid : null, deadline: this.deadline, step: this.step,
      match: this.match && { hands: this.match.hands, played: this.match.played, rows: this.match.rows.map((r) => ({ ...r, total: r.scores.reduce((n, x) => n + (x || 0), 0) })) },
      indicator: this.indicator, okey: this.ok, pile: this.pile.length, results: this.results,
      lastDiscard: this.lastDiscard ? this.lastDiscard.uid : null,
      melds: this.melds.map((m) => ({ id: m.id, uid: m.uid, tiles: m.tiles, pair: m.pair })), lastFine: this.lastFine,
      seats: this.seats.map((s) => ({ uid: s.uid, name: s.name, count: s.hand.length, opened: s.opened, fines: (s.fines || 0) + (s.gave || 0) + (s.okFines || 0), pairs: s.pairs, discard: s.discards[s.discards.length - 1] || null, playing: s.playing, left: s.left })),
      me: {
        seated: !!me, hand: me ? me.hand : [], opened: me ? me.opened : 0, pairs: !!(me && me.pairs),
        canAdd: !!(me && me.opened && me.openedTurn !== this.turnNo),
        took: mine && this.took && me.hand.includes(this.took) ? this.took.id : null,
        canTake: mine && this.step === 'draw' && !!this.lastDiscard && !this.noTake,
        drawn: mine && this.drawn ? this.drawn.id : null,
        islek: me && this.busy() && this.melds.length ? me.hand.filter((t) => this.islek(t)).map((t) => t.id) : [], // atarsa ceza yiyeceği taşlar
      },
    };
  }
}

const GAMES = { blackjack: Blackjack, poker: Poker, okey: Okey };
module.exports = { GAMES, newDeck, bjValue, score5, best7, handName, cmp, analyzeMeld, isPair };
