import { randomBytes } from 'node:crypto';
import type { AnswerContext } from './boardClient.ts';

type Reservation = { state: 'preparing'; token: string; revision: string };
type Prepared = {
    state: 'prepared';
    token: string;
    revision: string;
    context: AnswerContext;
};

export class AnswerPreparations {
    private readonly entries = new Map<string, Reservation | Prepared>();
    private readonly limit: number;
    constructor(limit = 100) {
        this.limit = limit;
    }

    get(id: string): Prepared | undefined {
        const value = this.entries.get(id);
        return value?.state === 'prepared' ? value : undefined;
    }
    delete(id: string): void {
        this.entries.delete(id);
    }

    async prepare(
        id: string,
        revision: string,
        read: () => Promise<AnswerContext>,
    ): Promise<Prepared> {
        const current = this.entries.get(id);
        if (current?.state === 'preparing')
            throw new Error('回答を準備中です。完了後に再試行してください');
        if (!current && this.entries.size >= this.limit)
            throw new Error(
                '回答準備の保持上限です。準備済みの回答を完了するかタブを開き直してください',
            );
        const reservation: Reservation = {
            state: 'preparing',
            token: randomBytes(24).toString('base64url'),
            revision,
        };
        this.entries.set(id, reservation);
        try {
            const context = await read();
            if (this.entries.get(id) !== reservation)
                throw new Error(
                    '回答の準備中に判断が終了したか、準備が失効しました',
                );
            const prepared: Prepared = {
                ...reservation,
                state: 'prepared',
                context,
            };
            this.entries.set(id, prepared);
            return prepared;
        } catch (error) {
            if (this.entries.get(id) === reservation) this.entries.delete(id);
            throw error;
        }
    }
}
