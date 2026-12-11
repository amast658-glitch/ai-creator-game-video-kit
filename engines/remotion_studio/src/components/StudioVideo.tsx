import React from 'react';
import { Html5Video, OffthreadVideo } from 'remotion';

export interface StudioVideoProps {
  src: string;
  startFrom?: number;
  volume?: number;
  style?: React.CSSProperties;
  offthread?: boolean;
}

export const StudioVideo: React.FC<StudioVideoProps> = ({
  src,
  startFrom = 0,
  volume = 1,
  style,
  offthread = false,
}) => {
  if (offthread) {
    return (
      <OffthreadVideo
        src={src}
        startFrom={startFrom}
        volume={volume}
        style={style}
      />
    );
  }
  return (
    <Html5Video
      src={src}
      trimBefore={startFrom}
      volume={volume}
      style={style}
    />
  );
};
