import { zipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { archiveEntries, extensionOf, kindByName, mediaType, peekKind, pictureType, sizeWords } from './kind';

const bytes = (...values: number[]) => new Uint8Array(values);
const text = (value: string) => new TextEncoder().encode(value);

describe('what Quick View takes a file for', () => {
  it('knows a PDF by its mark, whatever it is called', () => {
    expect(peekKind('عقد.pdf', text('%PDF-1.7\n1 0 obj'))).toBe('pdf');
    expect(peekKind('scan.dat', text('\n\n%PDF-1.4'))).toBe('pdf');
  });

  it('draws the pictures a web view draws, and sends TIFF through Create PDF', () => {
    expect(peekKind('a.png', bytes(0x89, 0x50, 0x4e, 0x47, 0, 0))).toBe('picture');
    expect(peekKind('photo.JPG', bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('picture');
    expect(peekKind('logo.svg', text('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('picture');
    expect(peekKind('scan.tiff', bytes(0x49, 0x49, 0x2a, 0x00, 8, 0))).toBe('document');
    // A picture named as a document is still a picture: the content decides.
    expect(peekKind('report.docx', bytes(0x89, 0x50, 0x4e, 0x47))).toBe('picture');
  });

  it('tells an Office file from any other zip', () => {
    const docx = zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'word/document.xml': strToU8('<w:document/>') });
    const plain = zipSync({ 'notes/readme.txt': strToU8('hello'), 'notes/': new Uint8Array() });
    expect(peekKind('letter.docx', docx)).toBe('document');
    expect(peekKind('files.zip', plain)).toBe('archive');
    const listed = archiveEntries(plain);
    expect(listed?.entries.map((entry) => entry.name).sort()).toEqual(['notes/', 'notes/readme.txt']);
    expect(listed?.entries.find((entry) => entry.name === 'notes/')?.folder).toBe(true);
    expect(listed?.more).toBe(0);
    // Something that only starts like a zip is listed as nothing, never thrown.
    expect(archiveEntries(bytes(0x50, 0x4b, 3, 4, 1, 2, 3))).toBeNull();
  });

  it('shows words as words, and web pages, Markdown and tables as pages', () => {
    expect(peekKind('notes.txt', text('مرحبا'))).toBe('text');
    expect(peekKind('settings.json', text('{"a":1}'))).toBe('text');
    expect(peekKind('LICENSE', text('MIT'))).toBe('text');
    expect(peekKind('page.html', text('<!doctype html><p>hi'))).toBe('document');
    expect(peekKind('read.md', text('# Title'))).toBe('document');
    expect(peekKind('table.csv', text('a,b\n1,2'))).toBe('document');
  });

  it('plays sound and film by their names, and leaves the rest alone', () => {
    expect(kindByName('clip.MP4')).toBe('video');
    expect(kindByName('voice.m4a')).toBe('sound');
    expect(kindByName('a.pdf')).toBeNull();
    expect(peekKind('clip.mp4', bytes(0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32))).toBe('video');
    expect(peekKind('setup.exe', bytes(0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0))).toBe('other');
    expect(peekKind('empty.bin', new Uint8Array())).toBe('other');
    expect(mediaType('voice.m4a')).toBe('audio/mp4');
    expect(pictureType('logo.svg', text('<svg/>'))).toBe('image/svg+xml');
    expect(pictureType('renamed.txt', bytes(0x89, 0x50, 0x4e, 0x47))).toBe('image/png');
  });

  it('writes sizes and extensions plainly', () => {
    expect(sizeWords(0, 'en')).toBe('0 B');
    expect(sizeWords(1536, 'en')).toBe('1.5 KB');
    expect(sizeWords(5 * 1024 * 1024, 'ar')).toContain('ميغابايت');
    expect(extensionOf('archive.tar.GZ')).toBe('gz');
    expect(extensionOf('.gitignore')).toBe('');
    expect(extensionOf('README')).toBe('');
  });
});
