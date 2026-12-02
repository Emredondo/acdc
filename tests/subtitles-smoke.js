import {parseSubtitles, subtitleAt} from '../subtitles.js';

const srt = parseSubtitles('1\r\n00:00:01,000 --> 00:00:02,500\r\nHola\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n<b>Segunda</b> línea\r\n');
if (srt.length !== 2 || subtitleAt(srt, 1500) !== 'Hola' || subtitleAt(srt, 2700) !== '' ||
    subtitleAt(srt, 3500) !== 'Segunda línea') throw new Error('No se interpretó SRT');

const vtt = parseSubtitles('WEBVTT\n\n00:01.000 --> 00:02.000 align:middle\nPrimera\n\nNOTE nota\n\n00:03.000 --> 00:04.000\nSegunda');
if (vtt.length !== 2 || subtitleAt(vtt, 1500) !== 'Primera' || subtitleAt(vtt, 3500) !== 'Segunda')
    throw new Error('No se interpretó WebVTT');
print('subtitles smoke OK');
