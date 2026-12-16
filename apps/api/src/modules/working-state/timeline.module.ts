import { Module } from '@nestjs/common';
import { TimelineService } from './timeline.service';

/** Tiny module so existing flows (handoffs, sessions) can record timeline events without cycles. */
@Module({
  providers: [TimelineService],
  exports: [TimelineService],
})
export class TimelineModule {}
