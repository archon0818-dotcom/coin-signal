# 기획서 4장 문구만 보고 새로 짠 참고 구현(Python). 실행: python3 reference.py  → '불일치 0' 이면 golden.json 과 같음
import json, math
import os
g = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'golden.json')))
FEE, VT, DAY = g['fee'], g['volTarget'], g['dayMs']
C = g['closes']; N = len(C['BTCUSDT'])

def votes(c):  # 인덱스별 '평균선 위 개수 >= 2'
    out = []
    for i in range(len(c)):
        n = 0
        for m in (20, 50, 100):
            if i >= m - 1 and c[i] > sum(c[i-m+1:i+1]) / m: n += 1
        out.append(1 if n >= 2 else 0)
    return out

def signal(c):
    v = votes(c); n = len(c)
    mean = lambda m: sum(c[n-m:]) / m
    flip = sorted(mean(m-1) for m in (20, 50, 100))[1]
    s = n - 1
    while s > 0 and v[s-1] == v[n-1]: s -= 1
    return dict(on=v[n-1], flip=flip, sinceIndex=s, sinceP=c[s])

def volw(c, i=None, vt=VT):
    i = len(c) - 1 if i is None else i
    if not vt or i < 30: return 1.0
    q = sum(math.log(c[k]/c[k-1])**2 for k in range(i-29, i+1))
    return min(1.0, vt / (math.sqrt(q/30*365) or 1e-9))

def port(data, frm, vt, initial):
    syms = list(data); k = len(syms)
    vote = {s: votes(data[s]) for s in syms}
    on = {s: [i >= 100 and bool(vote[s][i]) for i in range(N)] for s in syms}
    fresh = {s: [on[s][i] and not (i-1 >= 100 and vote[s][i-1]) for i in range(N)] for s in syms}
    cash, hold, trades, first, peak, mdd = 1.0, {}, [], True, 1.0, 0.0
    last = {}
    eq = lambda: cash + sum(h['qty']*last[s] for s, h in hold.items())
    for i in range(frm, N):
        for s in syms:
            last[s] = data[s][i]
            h = hold.get(s)
            if h and not on[s][i]:
                got = h['qty']*last[s]*(1-FEE); cash += got
                trades.append(dict(s=s, inIndex=h['inIndex'], outIndex=i, inP=h['inP'], outP=last[s], cost=h['cost'], ret=got/h['cost']-1)); del hold[s]
        total = eq()
        for s in syms:
            if not on[s][i] or s in hold or not (fresh[s][i] or (first and initial)): continue
            w = volw(data[s], i, vt); amt = min(cash, total/k*w)
            if amt <= 1e-9: continue
            hold[s] = dict(qty=amt*(1-FEE)/data[s][i], cost=amt, inIndex=i, inP=data[s][i], w=w); cash -= amt
        first = False
        e = eq()
        if e > peak: peak = e
        elif 1 - e/peak > mdd: mdd = 1 - e/peak
    return dict(mult=eq(), mdd=mdd, trades=len(trades), cash=cash, hold=hold, tr=trades)

bad = []
def eq_(name, a, b):
    ok = abs(a-b) <= 1e-9*max(1, abs(b))
    if not ok: bad.append((name, a, b))
for n, per in g['expect']['signals'].items():
    n = int(n)
    for s, e in per.items():
        c = C[s][:n]; r = signal(c)
        eq_(f'{n}{s}.on', r['on'], e['on']); eq_(f'{n}{s}.flip', r['flip'], e['flip'])
        eq_(f'{n}{s}.sinceIndex', r['sinceIndex'], e['sinceIndex']); eq_(f'{n}{s}.sinceP', r['sinceP'], e['sinceP'])
        eq_(f'{n}{s}.w', volw(c), e['volWeight']); wi = volw(c, r['sinceIndex']) if r['on'] else volw(c); eq_(f'{n}{s}.share', wi/2, e['share'])
for k, p in g['expect']['port'].items():
    a = p['args']; r = port(C, a['fromIndex'], a['volT'], a['initial']); e = p['res']
    eq_(k+'.mult', r['mult'], e['mult']); eq_(k+'.mdd', r['mdd'], e['mdd']); eq_(k+'.trades', r['trades'], e['trades']); eq_(k+'.cash', r['cash'], e['cash'])
    eq_(k+'.holdkeys', sorted(r['hold']) == sorted(e['hold']), True)
    for s, h in e['hold'].items():
        if s in r['hold']: eq_(k+'.hold.'+s+'.qty', r['hold'][s]['qty'], h['qty'])
    for j, t in enumerate(e['firstTrades']): eq_(f'{k}.first{j}.ret', r['tr'][j]['ret'], t['ret'])
    for j, t in enumerate(e['lastTrades']): eq_(f'{k}.last{j}.ret', r['tr'][len(r['tr'])-3+j]['ret'], t['ret'])
print('불일치', len(bad)); [print(b) for b in bad[:15]]
