import { describe, expect, it } from 'vitest';
import {
  nextOptimisticLocalRadioDelay,
  settlePendingLocalRadioDelay,
} from './useLocalRadioDelayControl';

describe('useLocalRadioDelayControl helpers (#175)', () => {
  it('acumula toques rápidos sobre o valor otimista antes da confirmação do servidor', () => {
    const tap1 = nextOptimisticLocalRadioDelay(null, 5, 0.5);
    expect(tap1).toBe(5.5);

    // Servidor ainda reporta 5s enquanto o usuário toca +0,5s mais duas vezes
    const tap2 = nextOptimisticLocalRadioDelay(tap1, 5, 0.5);
    expect(tap2).toBe(6);

    const tap3 = nextOptimisticLocalRadioDelay(tap2, 5, 0.5);
    expect(tap3).toBe(6.5);

    // Respeita limites mínimo (0s) e máximo (15s)
    expect(nextOptimisticLocalRadioDelay(0, 5, -0.5)).toBe(0);
    expect(nextOptimisticLocalRadioDelay(15, 5, 0.5)).toBe(15);
  });

  it('mantém o valor otimista em echos intermediários e limpa quando o servidor confirma', () => {
    expect(settlePendingLocalRadioDelay(null, 5)).toBeNull();
    // Echo intermediário de 5.5s enquanto o alvo final é 6.5s não apaga o pendente
    expect(settlePendingLocalRadioDelay(6.5, 5.5)).toBe(6.5);
    // Quando o servidor confirma 6.5s, o pendente é limpo
    expect(settlePendingLocalRadioDelay(6.5, 6.5)).toBeNull();
  });
});
